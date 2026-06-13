import { isNode, pascalCase, RegisteredValueNode, snakeCase, ValueNode } from '@codama/nodes';
import { visit, Visitor } from '@codama/visitors-core';

import { ImportMap } from './ImportMap';
import { getBytesFromBytesValueNode, GetImportFromFunction, rubyBytesLiteral, rubyStringLiteral } from './utils';

const NUMBER_BYTE_SIZES: Record<string, number> = {
    i16: 2,
    i32: 4,
    i64: 8,
    i8: 1,
    u16: 2,
    u32: 4,
    u64: 8,
    u8: 1,
};

export function renderValueNode(
    value: ValueNode,
    getImportFrom?: GetImportFromFunction,
): {
    imports: ImportMap;
    render: string;
} {
    return visit(value, renderValueNodeVisitor(getImportFrom));
}

export function renderValueNodeVisitor(_getImportFrom?: GetImportFromFunction): Visitor<
    {
        imports: ImportMap;
        render: string;
    },
    RegisteredValueNode['kind']
> {
    return {
        visitArrayValue(node) {
            const list = node.items.map(v => visit(v, this));
            return {
                imports: new ImportMap().mergeWith(...list.map(c => c.imports)),
                render: `[${list.map(c => c.render).join(', ')}]`,
            };
        },
        visitBooleanValue(node) {
            return {
                imports: new ImportMap(),
                render: node.boolean ? 'true' : 'false',
            };
        },
        visitBytesValue(node) {
            const bytes = getBytesFromBytesValueNode(node);
            return {
                imports: new ImportMap(),
                render: rubyBytesLiteral(bytes),
            };
        },
        visitConstantValue(node) {
            if (isNode(node.value, 'bytesValueNode')) {
                return visit(node.value, this);
            }
            if (isNode(node.type, 'stringTypeNode') && isNode(node.value, 'stringValueNode')) {
                return {
                    imports: new ImportMap(),
                    render: rubyStringLiteral(node.value.string),
                };
            }
            if (isNode(node.type, 'numberTypeNode') && isNode(node.value, 'numberValueNode')) {
                // Render the number as its little-endian byte representation.
                const { format, endian } = node.type;
                const size = NUMBER_BYTE_SIZES[format];
                if (size === undefined) {
                    throw new Error(`Unsupported constant number format: ${format}`);
                }
                let value = BigInt(node.value.number);
                if (value < 0n) value += 1n << BigInt(size * 8);
                const bytes: number[] = [];
                for (let i = 0; i < size; i++) {
                    bytes.push(Number((value >> BigInt(8 * i)) & 0xffn));
                }
                if (endian === 'be') bytes.reverse();
                return {
                    imports: new ImportMap(),
                    render: rubyBytesLiteral(Uint8Array.from(bytes)),
                };
            }
            throw new Error('Unsupported constant value type.');
        },
        visitEnumValue(node) {
            const imports = new ImportMap().add(`types/${snakeCase(node.enum.name)}`);
            const enumName = pascalCase(node.enum.name);
            const variantPascal = pascalCase(node.variant);

            // No payload: assume a scalar enum, rendered as the integer constant.
            if (!node.value) {
                return { imports, render: `${enumName}::${snakeCase(node.variant).toUpperCase()}` };
            }

            // Variant with a payload: rendered as a variant class instance.
            if (isNode(node.value, 'structValueNode')) {
                const fields = node.value.fields.map(field => visit(field, this));
                return {
                    imports: imports.mergeWith(...fields.map(f => f.imports)),
                    render: `${enumName}::${variantPascal}.new(${fields.map(f => f.render).join(', ')})`,
                };
            }
            if (isNode(node.value, 'tupleValueNode')) {
                const tuple = visit(node.value, this);
                return {
                    imports: imports.mergeWith(tuple.imports),
                    render: `${enumName}::${variantPascal}.new(fields: ${tuple.render})`,
                };
            }
            const child = visit(node.value, this);
            return {
                imports: imports.mergeWith(child.imports),
                render: `${enumName}::${variantPascal}.new(fields: [${child.render}])`,
            };
        },
        visitMapEntryValue(node) {
            const mapKey = visit(node.key, this);
            const mapValue = visit(node.value, this);
            return {
                imports: mapKey.imports.mergeWith(mapValue.imports),
                render: `${mapKey.render} => ${mapValue.render}`,
            };
        },
        visitMapValue(node) {
            const map = node.entries.map(entry => visit(entry, this));
            return {
                imports: new ImportMap().mergeWith(...map.map(c => c.imports)),
                render: `{ ${map.map(c => c.render).join(', ')} }`,
            };
        },
        visitNoneValue() {
            return {
                imports: new ImportMap(),
                render: 'nil',
            };
        },
        visitNumberValue(node) {
            return {
                imports: new ImportMap(),
                render: node.number.toString(),
            };
        },
        visitPublicKeyValue(node) {
            return {
                imports: new ImportMap().add('shared/pubkey'),
                render: `Pubkey.from_base58(${rubyStringLiteral(node.publicKey)})`,
            };
        },
        visitSetValue(node) {
            const set = node.items.map(v => visit(v, this));
            return {
                imports: new ImportMap().mergeWith(...set.map(c => c.imports)),
                render: `Set.new([${set.map(c => c.render).join(', ')}])`,
            };
        },
        visitSomeValue(node) {
            return visit(node.value, this);
        },
        visitStringValue(node) {
            return {
                imports: new ImportMap(),
                render: rubyStringLiteral(node.string),
            };
        },
        visitStructFieldValue(node) {
            const structValue = visit(node.value, this);
            return {
                imports: structValue.imports,
                render: `${snakeCase(node.name)}: ${structValue.render}`,
            };
        },
        visitStructValue(node) {
            const struct = node.fields.map(field => visit(field, this));
            return {
                imports: new ImportMap().mergeWith(...struct.map(c => c.imports)),
                render: `{ ${struct.map(c => c.render).join(', ')} }`,
            };
        },
        visitTupleValue(node) {
            const tuple = node.items.map(v => visit(v, this));
            return {
                imports: new ImportMap().mergeWith(...tuple.map(c => c.imports)),
                render: `[${tuple.map(c => c.render).join(', ')}]`,
            };
        },
    };
}
