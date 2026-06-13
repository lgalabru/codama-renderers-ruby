import { CODAMA_ERROR__RENDERERS__UNSUPPORTED_NODE, CodamaError } from '@codama/errors';
import {
    CountNode,
    isNode,
    isScalarEnum,
    NumberFormat,
    NumberTypeNode,
    numberTypeNode,
    parseDocs,
    pascalCase,
    prefixedCountNode,
    REGISTERED_TYPE_NODE_KINDS,
    resolveNestedTypeNode,
    snakeCase,
    StructTypeNode,
    VALUE_NODES,
} from '@codama/nodes';
import { extendVisitor, mergeVisitor, pipe, visit, Visitor } from '@codama/visitors-core';

import { ImportMap } from './ImportMap';
import { renderValueNode } from './renderValueNodeVisitor';
import {
    GetImportFromFunction,
    indent,
    renderStructClass,
    replaceValue,
    rubyBlock,
    RubyStructField,
    rubyDocComment,
} from './utils';

export type TypeManifest = {
    /** Expression reading a value of this type from `reader`. */
    decode: string;
    /** Full Ruby class/module definition when visiting accounts, defined types or top-level structs. */
    definition: string;
    /** Human readable Ruby type used in documentation comments. */
    docType: string;
    /** Statement(s) writing the `{{VAL}}` placeholder to `writer`. */
    encode: string;
    imports: ImportMap;
    /** Additional class/module definitions hoisted next to the main definition. */
    nestedDefinitions: string[];
};

// Map Codama number formats to Borsh runtime reader/writer method names.
const NUMBER_FORMAT_MAP: Partial<Record<NumberFormat, string>> = {
    f32: 'f32',
    f64: 'f64',
    i128: 'i128',
    i16: 'i16',
    i32: 'i32',
    i64: 'i64',
    i8: 'i8',
    shortU16: 'short_u16',
    u128: 'u128',
    u16: 'u16',
    u32: 'u32',
    u64: 'u64',
    u8: 'u8',
};

type TypeManifestVisitorKinds =
    | (typeof REGISTERED_TYPE_NODE_KINDS)[number]
    | 'accountNode'
    | 'definedTypeLinkNode'
    | 'definedTypeNode';

export function getTypeManifestVisitor(options: {
    getImportFrom: GetImportFromFunction;
    parentName?: string | null;
    programName?: string;
    topLevel?: boolean;
}): Visitor<TypeManifest, TypeManifestVisitorKinds> {
    const { getImportFrom } = options;
    const errorPrefix = options.programName ? `${options.programName}: ` : '';
    let parentName: string | null = options.parentName ?? null;
    let topLevel: boolean = options.topLevel ?? false;
    let parentSize: NumberTypeNode | number | null = null;
    let pendingDocs: string[] = [];
    let pendingClassConstants: string[] = [];
    let varCounter = 0;
    const nextVar = (prefix: string): string => `${prefix}${++varCounter}`;

    const emptyManifest = (): TypeManifest => ({
        decode: '',
        definition: '',
        docType: '',
        encode: '',
        imports: new ImportMap(),
        nestedDefinitions: [],
    });

    const consumeDocs = (): string[] => {
        const docs = pendingDocs;
        pendingDocs = [];
        return docs;
    };

    const consumeClassConstants = (): string[] => {
        const constants = pendingClassConstants;
        pendingClassConstants = [];
        return constants;
    };

    const numberMethod = (format: NumberFormat, endian: string): string => {
        if (endian !== 'le') {
            throw new Error('Number endianness not supported by Borsh');
        }
        const method = NUMBER_FORMAT_MAP[format];
        if (!method) {
            throw new Error(`Number format not supported: ${format}`);
        }
        return method;
    };

    return pipe(
        mergeVisitor(
            emptyManifest,
            (_, values): TypeManifest => {
                if (values.length === 1) return values[0];
                return {
                    decode: values.map(v => v.decode).join('; '),
                    definition: values
                        .map(v => v.definition)
                        .filter(Boolean)
                        .join('\n\n'),
                    docType: values.map(v => v.docType).join(', '),
                    encode: values.map(v => v.encode).join('\n'),
                    imports: new ImportMap().mergeWith(...values.map(v => v.imports)),
                    nestedDefinitions: values.flatMap(v => v.nestedDefinitions),
                };
            },
            { keys: [...REGISTERED_TYPE_NODE_KINDS, 'definedTypeLinkNode', 'definedTypeNode', 'accountNode'] },
        ),
        v =>
            extendVisitor(v, {
                visitAccount(account, { self }) {
                    parentName = pascalCase(account.name);
                    topLevel = true;
                    pendingDocs = parseDocs(account.docs);
                    pendingClassConstants = account.size != null ? [`SIZE = ${account.size}`] : [];
                    const manifest = visit(account.data, self);
                    parentName = null;
                    topLevel = false;
                    pendingDocs = [];
                    pendingClassConstants = [];
                    return manifest;
                },

                visitArrayType(arrayType, { self }) {
                    const child = visit(arrayType.item, self);
                    const item = nextVar('item');
                    const itemEncode = replaceValue(child.encode, item);
                    const manifest = {
                        ...child,
                        docType: `Array<${child.docType}>`,
                    };

                    if (isNode(arrayType.count, 'fixedCountNode')) {
                        const size = arrayType.count.value;
                        return {
                            ...manifest,
                            decode: `reader.array(${size}) { ${child.decode} }`,
                            encode: rubyBlock(`writer.array({{VAL}}, ${size})`, item, itemEncode),
                        };
                    }

                    if (isNode(arrayType.count, 'remainderCountNode')) {
                        return {
                            ...manifest,
                            decode: `reader.until_eof { ${child.decode} }`,
                            encode: rubyBlock('writer.array({{VAL}})', item, itemEncode),
                        };
                    }

                    const prefixFormat = resolveNestedTypeNode(arrayType.count.prefix).format;
                    const prefixMethod = numberMethod(prefixFormat, resolveNestedTypeNode(arrayType.count.prefix).endian);
                    const args = prefixMethod === 'u32' ? '' : `, :${prefixMethod}`;
                    return {
                        ...manifest,
                        decode: `reader.vec${prefixMethod === 'u32' ? '' : `(:${prefixMethod})`} { ${child.decode} }`,
                        encode: rubyBlock(`writer.vec({{VAL}}${args})`, item, itemEncode),
                    };
                },

                visitBooleanType(booleanType) {
                    const resolvedSize = resolveNestedTypeNode(booleanType.size);
                    if (resolvedSize.format === 'u8' && resolvedSize.endian === 'le') {
                        return {
                            ...emptyManifest(),
                            decode: 'reader.bool',
                            docType: 'Boolean',
                            encode: 'writer.bool({{VAL}})',
                        };
                    }
                    throw new Error('Bool size not supported by Borsh');
                },

                visitBytesType() {
                    const manifest = { ...emptyManifest(), docType: 'String (bytes)' };
                    if (typeof parentSize === 'number') {
                        return {
                            ...manifest,
                            decode: `reader.read(${parentSize})`,
                            encode: `writer.fixed_bytes({{VAL}}, ${parentSize})`,
                        };
                    }
                    if (parentSize && typeof parentSize === 'object') {
                        const method = numberMethod(parentSize.format, parentSize.endian);
                        const args = method === 'u32' ? '' : `, :${method}`;
                        return {
                            ...manifest,
                            decode: `reader.read(reader.${method})`,
                            encode: `writer.prefixed_bytes({{VAL}}${args})`,
                        };
                    }
                    return {
                        ...manifest,
                        decode: 'reader.remainder',
                        encode: 'writer.raw({{VAL}})',
                    };
                },

                visitDefinedType(definedType, { self }) {
                    parentName = pascalCase(definedType.name);
                    topLevel = true;
                    pendingDocs = parseDocs(definedType.docs);
                    const manifest = visit(definedType.type, self);
                    parentName = null;
                    topLevel = false;

                    const name = pascalCase(definedType.name);
                    if (manifest.definition !== '') {
                        pendingDocs = [];
                        return manifest;
                    }

                    // Type alias (e.g. a defined type pointing to a number, tuple or array):
                    // wrap the codec into a module so links can use a uniform interface.
                    const docs = consumeDocs();
                    const aliasDefinition = [
                        `${rubyDocComment(docs)}module ${name}`,
                        indent(
                            [
                                `def self.serialize(writer, value)`,
                                indent(replaceValue(manifest.encode, 'value')),
                                '  writer',
                                'end',
                                '',
                                'def self.deserialize(reader)',
                                `  ${manifest.decode}`,
                                'end',
                                '',
                                'def self.from_bytes(bytes)',
                                '  deserialize(Borsh::Reader.new(bytes))',
                                'end',
                            ].join('\n'),
                        ),
                        'end',
                    ].join('\n');

                    return {
                        ...manifest,
                        decode: `${name}.deserialize(reader)`,
                        definition: aliasDefinition,
                        docType: name,
                        encode: `${name}.serialize(writer, {{VAL}})`,
                    };
                },

                visitDefinedTypeLink(node) {
                    const name = pascalCase(node.name);
                    const importFrom = getImportFrom(node);
                    const imports = new ImportMap().add(
                        importFrom === 'generatedTypes' ? `types/${snakeCase(node.name)}` : importFrom,
                    );
                    return {
                        ...emptyManifest(),
                        decode: `${name}.deserialize(reader)`,
                        docType: name,
                        encode: `${name}.serialize(writer, {{VAL}})`,
                        imports,
                    };
                },

                visitEnumType(enumType, { self }) {
                    const wasTopLevel = topLevel;
                    topLevel = false;
                    const originalParentName = parentName;
                    if (!originalParentName) {
                        throw new Error('Enum type must have a parent name.');
                    }
                    const name = pascalCase(originalParentName);
                    const docs = consumeDocs();
                    consumeClassConstants();

                    const resolvedSize = resolveNestedTypeNode(enumType.size);
                    const sizeMethod = numberMethod(resolvedSize.format, resolvedSize.endian);

                    // Scalar enum: a module holding integer constants.
                    if (isScalarEnum(enumType)) {
                        const constants = enumType.variants.map((variant, index) => {
                            const discriminant =
                                'discriminantValue' in variant && variant.discriminantValue !== undefined
                                    ? Number(variant.discriminantValue)
                                    : index;
                            return `${snakeCase(variant.name).toUpperCase()} = ${discriminant}`;
                        });
                        const definition = [
                            `${rubyDocComment(docs)}module ${name}`,
                            indent(
                                [
                                    constants.join('\n'),
                                    '',
                                    'def self.serialize(writer, value)',
                                    `  writer.${sizeMethod}(value)`,
                                    '  writer',
                                    'end',
                                    '',
                                    'def self.deserialize(reader)',
                                    `  reader.${sizeMethod}`,
                                    'end',
                                    '',
                                    'def self.from_bytes(bytes)',
                                    '  deserialize(Borsh::Reader.new(bytes))',
                                    'end',
                                ].join('\n'),
                            ),
                            'end',
                        ].join('\n');

                        const manifest: TypeManifest = {
                            ...emptyManifest(),
                            decode: `${name}.deserialize(reader)`,
                            definition: wasTopLevel ? definition : '',
                            docType: 'Integer',
                            encode: `${name}.serialize(writer, {{VAL}})`,
                        };
                        if (!wasTopLevel) manifest.nestedDefinitions = [definition];
                        return manifest;
                    }

                    // Data enum: a base class with one subclass per variant.
                    const imports = new ImportMap();
                    const nestedDefinitions: string[] = [];
                    const variantClasses: string[] = [];
                    const dispatchLines: string[] = [];

                    enumType.variants.forEach((variant, index) => {
                        const variantName = pascalCase(variant.name);
                        let fields: RubyStructField[] = [];

                        if (isNode(variant, 'enumStructVariantTypeNode')) {
                            parentName = name + variantName;
                            const extracted = extractStructFields(resolveNestedTypeNode(variant.struct), self);
                            parentName = originalParentName;
                            fields = extracted.fields;
                            imports.mergeWith(extracted.imports);
                            nestedDefinitions.push(...extracted.nestedDefinitions);
                        } else if (isNode(variant, 'enumTupleVariantTypeNode')) {
                            parentName = name + variantName;
                            const tupleManifest = visit(variant.tuple, self);
                            parentName = originalParentName;
                            imports.mergeWith(tupleManifest.imports);
                            nestedDefinitions.push(...tupleManifest.nestedDefinitions);
                            fields = [
                                {
                                    decode: tupleManifest.decode,
                                    defaultValue: null,
                                    docs: [],
                                    docType: tupleManifest.docType,
                                    encode: tupleManifest.encode,
                                    name: 'fields',
                                    omitted: false,
                                    omittedValue: null,
                                },
                            ];
                        }

                        dispatchLines.push(`when ${index} then ${variantName}.read_fields(reader)`);
                        variantClasses.push(
                            renderStructClass({
                                classConstants: [`VARIANT_INDEX = ${index}`],
                                className: variantName,
                                deserializeMethodName: 'read_fields',
                                fields,
                                includeFromBytes: false,
                                parentClass: name,
                                serializePrelude: [`writer.${sizeMethod}(${index})`],
                            }),
                        );
                    });

                    const baseBody = [
                        'def self.deserialize(reader)',
                        `  variant_index = reader.${sizeMethod}`,
                        '  case variant_index',
                        ...dispatchLines.map(line => `  ${line}`),
                        '  else',
                        `    raise Borsh::Error, "${errorPrefix}unknown variant index #{variant_index} for ${name}"`,
                        '  end',
                        'end',
                        '',
                        'def self.from_bytes(bytes)',
                        '  deserialize(Borsh::Reader.new(bytes))',
                        'end',
                        '',
                        'def self.serialize(writer, value)',
                        '  value.serialize(writer)',
                        '  writer',
                        'end',
                        '',
                        variantClasses.join('\n\n'),
                    ].join('\n');

                    const definition = `${rubyDocComment(docs)}class ${name}\n${indent(baseBody)}\nend`;

                    const manifest: TypeManifest = {
                        decode: `${name}.deserialize(reader)`,
                        definition: wasTopLevel ? definition : '',
                        docType: name,
                        encode: `${name}.serialize(writer, {{VAL}})`,
                        imports,
                        nestedDefinitions,
                    };
                    if (!wasTopLevel) manifest.nestedDefinitions = [...nestedDefinitions, definition];
                    return manifest;
                },

                visitFixedSizeType(fixedSizeType, { self }) {
                    parentSize = fixedSizeType.size;
                    const manifest = visit(fixedSizeType.type, self);
                    parentSize = null;
                    return manifest;
                },

                visitMapType(mapType, { self }) {
                    const key = visit(mapType.key, self);
                    const value = visit(mapType.value, self);
                    const k = nextVar('key');
                    const v = nextVar('value');
                    const entryEncode = `${replaceValue(key.encode, k)}\n${replaceValue(value.encode, v)}`;
                    const entryDecode = `[${key.decode}, ${value.decode}]`;
                    const manifest = {
                        decode: '',
                        definition: '',
                        docType: `Hash<${key.docType}, ${value.docType}>`,
                        encode: '',
                        imports: new ImportMap().mergeWith(key.imports, value.imports),
                        nestedDefinitions: [...key.nestedDefinitions, ...value.nestedDefinitions],
                    };

                    const count: CountNode =
                        (mapType as { count?: CountNode }).count ?? prefixedCountNode(numberTypeNode('u32'));
                    if (isNode(count, 'fixedCountNode')) {
                        return {
                            ...manifest,
                            decode: `reader.array(${count.value}) { ${entryDecode} }.to_h`,
                            encode: rubyBlock(
                                `writer.map({{VAL}}, format: nil, expected: ${count.value})`,
                                `${k}, ${v}`,
                                entryEncode,
                            ),
                        };
                    }
                    if (isNode(count, 'remainderCountNode')) {
                        return {
                            ...manifest,
                            decode: `reader.until_eof { ${entryDecode} }.to_h`,
                            encode: rubyBlock(`writer.map({{VAL}}, format: nil)`, `${k}, ${v}`, entryEncode),
                        };
                    }
                    const prefix = resolveNestedTypeNode(count.prefix);
                    const method = numberMethod(prefix.format, prefix.endian);
                    return {
                        ...manifest,
                        decode: `reader.map${method === 'u32' ? '' : `(:${method})`} { ${entryDecode} }`,
                        encode: rubyBlock(
                            `writer.map({{VAL}}${method === 'u32' ? '' : `, format: :${method}`})`,
                            `${k}, ${v}`,
                            entryEncode,
                        ),
                    };
                },

                visitNumberType(numberType) {
                    const method = numberMethod(numberType.format, numberType.endian);
                    return {
                        ...emptyManifest(),
                        decode: `reader.${method}`,
                        docType: numberType.format.startsWith('f') ? 'Float' : 'Integer',
                        encode: `writer.${method}({{VAL}})`,
                    };
                },

                visitOptionType(optionType, { self }) {
                    if (optionType.fixed) {
                        throw new Error('Fixed options are not supported by the Ruby renderer.');
                    }
                    const prefix = resolveNestedTypeNode(optionType.prefix);
                    const method = numberMethod(prefix.format, prefix.endian);
                    const child = visit(optionType.item, self);
                    const value = nextVar('value');
                    const args = method === 'u8' ? '' : `, :${method}`;
                    return {
                        ...child,
                        decode: `reader.option${method === 'u8' ? '' : `(:${method})`} { ${child.decode} }`,
                        docType: `${child.docType} | nil`,
                        encode: rubyBlock(`writer.option({{VAL}}${args})`, value, replaceValue(child.encode, value)),
                    };
                },

                visitPublicKeyType() {
                    return {
                        ...emptyManifest(),
                        decode: 'reader.pubkey',
                        docType: 'Pubkey',
                        encode: 'writer.pubkey({{VAL}})',
                        imports: new ImportMap().add('shared/pubkey'),
                    };
                },

                visitRemainderOptionType(node) {
                    throw new CodamaError(CODAMA_ERROR__RENDERERS__UNSUPPORTED_NODE, { kind: node.kind, node });
                },

                visitSetType(setType, { self }) {
                    const child = visit(setType.item, self);
                    const item = nextVar('item');
                    const itemEncode = replaceValue(child.encode, item);
                    const manifest = { ...child, docType: `Set<${child.docType}>` };

                    const count: CountNode =
                        (setType as { count?: CountNode }).count ?? prefixedCountNode(numberTypeNode('u32'));
                    if (isNode(count, 'fixedCountNode')) {
                        return {
                            ...manifest,
                            decode: `Set.new(reader.array(${count.value}) { ${child.decode} })`,
                            encode: rubyBlock(`writer.array({{VAL}}.to_a, ${count.value})`, item, itemEncode),
                        };
                    }
                    if (isNode(count, 'remainderCountNode')) {
                        return {
                            ...manifest,
                            decode: `Set.new(reader.until_eof { ${child.decode} })`,
                            encode: rubyBlock('writer.array({{VAL}}.to_a)', item, itemEncode),
                        };
                    }
                    const prefix = resolveNestedTypeNode(count.prefix);
                    const method = numberMethod(prefix.format, prefix.endian);
                    const args = method === 'u32' ? '' : `, :${method}`;
                    return {
                        ...manifest,
                        decode: `Set.new(reader.vec${method === 'u32' ? '' : `(:${method})`} { ${child.decode} })`,
                        encode: rubyBlock(`writer.vec({{VAL}}.to_a${args})`, item, itemEncode),
                    };
                },

                visitSizePrefixType(sizePrefixType, { self }) {
                    parentSize = resolveNestedTypeNode(sizePrefixType.prefix);
                    const manifest = visit(sizePrefixType.type, self);
                    parentSize = null;
                    return manifest;
                },

                visitStringType() {
                    const manifest = { ...emptyManifest(), docType: 'String' };
                    if (typeof parentSize === 'number') {
                        return {
                            ...manifest,
                            decode: `reader.read(${parentSize})`,
                            encode: `writer.fixed_str({{VAL}}, ${parentSize})`,
                        };
                    }
                    if (parentSize && typeof parentSize === 'object') {
                        const method = numberMethod(parentSize.format, parentSize.endian);
                        const args = method === 'u32' ? '' : `(:${method})`;
                        return {
                            ...manifest,
                            decode: `reader.str${args}`,
                            encode: `writer.str({{VAL}}${method === 'u32' ? '' : `, :${method}`})`,
                        };
                    }
                    // Remainder string.
                    return {
                        ...manifest,
                        decode: 'reader.remainder_str',
                        encode: 'writer.raw({{VAL}})',
                    };
                },

                visitStructType(structType, { self }) {
                    const wasTopLevel = topLevel;
                    topLevel = false;
                    const originalParentName = parentName;
                    if (!originalParentName) {
                        throw new Error('Struct type must have a parent name.');
                    }
                    const className = pascalCase(originalParentName);
                    const docs = consumeDocs();
                    const classConstants = consumeClassConstants();

                    const { fields, imports, nestedDefinitions } = extractStructFields(structType, self);
                    const definition = renderStructClass({ classConstants, className, docs, fields });

                    const manifest: TypeManifest = {
                        decode: `${className}.deserialize(reader)`,
                        definition: wasTopLevel ? definition : '',
                        docType: className,
                        encode: `{{VAL}}.serialize(writer)`,
                        imports,
                        nestedDefinitions,
                    };
                    if (!wasTopLevel) manifest.nestedDefinitions = [...nestedDefinitions, definition];
                    return manifest;
                },

                visitTupleType(tupleType, { self }) {
                    const items = tupleType.items.map(item => visit(item, self));
                    return {
                        decode: `[${items.map(item => item.decode).join(', ')}]`,
                        definition: '',
                        docType: `[${items.map(item => item.docType).join(', ')}]`,
                        encode: items.map((item, index) => replaceValue(item.encode, `{{VAL}}[${index}]`)).join('\n'),
                        imports: new ImportMap().mergeWith(...items.map(item => item.imports)),
                        nestedDefinitions: items.flatMap(item => item.nestedDefinitions),
                    };
                },

                visitZeroableOptionType(node) {
                    throw new CodamaError(CODAMA_ERROR__RENDERERS__UNSUPPORTED_NODE, { kind: node.kind, node });
                },
            }),
    );

    /** Visits every field of a struct type node and gathers the data needed to render a class. */
    function extractStructFields(
        structType: StructTypeNode,
        self: Visitor<TypeManifest, TypeManifestVisitorKinds>,
    ): { fields: RubyStructField[]; imports: ImportMap; nestedDefinitions: string[] } {
        const imports = new ImportMap();
        const nestedDefinitions: string[] = [];
        const originalParentName = parentName;

        const fields = structType.fields.map((field): RubyStructField => {
            parentName = pascalCase(originalParentName ?? '') + pascalCase(field.name);
            const manifest = visit(field.type, self);
            parentName = originalParentName;
            imports.mergeWith(manifest.imports);
            nestedDefinitions.push(...manifest.nestedDefinitions);

            const hasValueDefault = !!field.defaultValue && isNode(field.defaultValue, VALUE_NODES);
            let defaultRender: string | null = null;
            if (hasValueDefault) {
                const rendered = renderValueNode(field.defaultValue!, getImportFrom);
                imports.mergeWith(rendered.imports);
                defaultRender = rendered.render;
            }
            const omitted = hasValueDefault && field.defaultValueStrategy === 'omitted';

            return {
                decode: manifest.decode,
                defaultValue: omitted ? null : defaultRender,
                docs: parseDocs(field.docs),
                docType: manifest.docType,
                encode: manifest.encode,
                name: snakeCase(field.name),
                omitted,
                omittedValue: omitted ? defaultRender : null,
            };
        });

        return { fields, imports, nestedDefinitions };
    }
}
