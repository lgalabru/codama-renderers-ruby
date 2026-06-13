import { indent, rubyDocComment } from './render';

/** Replaces the `{{VAL}}` placeholder of an encode template with an actual Ruby expression. */
export function replaceValue(encodeTemplate: string, expression: string): string {
    return encodeTemplate.replace(/\{\{VAL\}\}/g, expression);
}

/**
 * Renders a Ruby block. Uses a single-line `{ ... }` block when the body is a
 * short single statement and a multi-line `do ... end` block otherwise, so
 * that nested encoders stay readable and lint-clean.
 */
export function rubyBlock(call: string, params: string, body: string): string {
    const singleLine = !body.includes('\n') && call.length + params.length + body.length < 90;
    if (singleLine) {
        return params === '' ? `${call} { ${body} }` : `${call} { |${params}| ${body} }`;
    }
    const header = params === '' ? `${call} do` : `${call} do |${params}|`;
    return `${header}\n${indent(body)}\nend`;
}

/**
 * Joins `items` with commas, wrapping into continuation lines aligned with the
 * first item (RuboCop's `with_first_argument`/`with_first_element` layouts)
 * whenever a line would exceed `maxWidth` characters.
 */
export function wrapAligned(prefix: string, items: string[], suffix = '', maxWidth = 100): string {
    const continuation = ' '.repeat(prefix.length);
    const lines: string[] = [];
    let current = prefix;
    items.forEach((item, index) => {
        if (index === 0) {
            current += item;
            return;
        }
        if (current.length + 2 + item.length > maxWidth) {
            lines.push(`${current},`);
            current = continuation + item;
        } else {
            current += `, ${item}`;
        }
    });
    lines.push(current + suffix);
    return lines.join('\n');
}

export type RubyStructField = {
    /** Expression reading the field value from `reader`. */
    decode: string;
    /** Rendered Ruby literal used as the keyword-argument default (optional fields). */
    defaultValue: string | null;
    /** Human readable Ruby type for documentation purposes. */
    docType: string;
    docs: string[];
    /** Statement(s) writing `{{VAL}}` to `writer`. */
    encode: string;
    /** Field name in snake_case. */
    name: string;
    /** Whether the field is omitted from the public API and always encoded as a constant. */
    omitted: boolean;
    /** Rendered Ruby literal encoded in place of omitted fields. */
    omittedValue: string | null;
};

export type RenderStructClassScope = {
    /** Extra constant declarations placed at the top of the class body (e.g. `SIZE = 82`). */
    classConstants?: string[];
    className: string;
    /** Name of the class-level deserialization method. Defaults to `deserialize`. */
    deserializeMethodName?: string;
    docs?: string[];
    fields: RubyStructField[];
    /** Whether to generate the `from_bytes` convenience method. Defaults to true. */
    includeFromBytes?: boolean;
    parentClass?: string;
    /** Statements inserted at the beginning of `serialize` (e.g. enum variant index). */
    serializePrelude?: string[];
};

/** Renders a plain Ruby data class with Borsh `serialize` / `deserialize` methods. */
export function renderStructClass(scope: RenderStructClassScope): string {
    const {
        className,
        classConstants = [],
        deserializeMethodName = 'deserialize',
        docs = [],
        fields,
        includeFromBytes = true,
        parentClass,
        serializePrelude = [],
    } = scope;

    const visibleFields = fields.filter(field => !field.omitted);
    const sections: string[] = [];

    if (classConstants.length > 0) {
        sections.push(classConstants.join('\n'));
    }

    if (visibleFields.length > 0) {
        sections.push(
            wrapAligned(
                'attr_reader ',
                visibleFields.map(field => `:${field.name}`),
            ),
        );

        const params = visibleFields.map(field =>
            field.defaultValue === null ? `${field.name}:` : `${field.name}: ${field.defaultValue}`,
        );
        const singleLineSignature = `def initialize(${params.join(', ')})`;
        const signature =
            singleLineSignature.length <= 100
                ? singleLineSignature
                : `def initialize(\n${params.map(param => `  ${param}`).join(',\n')}\n)`;
        const initializeLines = [signature];
        if (parentClass) initializeLines.push('  super()');
        visibleFields.forEach(field => initializeLines.push(`  @${field.name} = ${field.name}`));
        initializeLines.push('end');
        sections.push(initializeLines.join('\n'));
    }

    // Class-level deserialization.
    const readerParam = fields.length === 0 ? '_reader' : 'reader';
    const deserializeLines = [`def self.${deserializeMethodName}(${readerParam})`];
    if (visibleFields.length > 0) {
        deserializeLines.push('  fields = {}');
        fields.forEach(field => {
            if (field.omitted) {
                deserializeLines.push(indent(field.decode));
            } else {
                deserializeLines.push(indent(`fields[:${field.name}] = ${field.decode}`));
            }
        });
        deserializeLines.push('  new(**fields)');
    } else {
        fields.forEach(field => deserializeLines.push(indent(field.decode)));
        deserializeLines.push('  new');
    }
    deserializeLines.push('end');
    sections.push(deserializeLines.join('\n'));

    if (includeFromBytes) {
        sections.push(
            [`def self.from_bytes(bytes)`, `  ${deserializeMethodName}(Borsh::Reader.new(bytes))`, 'end'].join('\n'),
        );
    }

    sections.push(['def self.serialize(writer, value)', '  value.serialize(writer)', '  writer', 'end'].join('\n'));

    // Instance-level serialization.
    const serializeLines = ['def serialize(writer = Borsh::Writer.new)'];
    serializePrelude.forEach(statement => serializeLines.push(indent(statement)));
    fields.forEach(field => {
        const expression = field.omitted ? (field.omittedValue ?? 'nil') : `@${field.name}`;
        serializeLines.push(indent(replaceValue(field.encode, expression)));
    });
    serializeLines.push('  writer');
    serializeLines.push('end');
    sections.push(serializeLines.join('\n'));

    sections.push(['def to_bytes', '  serialize.to_s', 'end'].join('\n'));

    // Equality and hashing (value-object semantics).
    const comparisons = [
        'other.class == self.class',
        ...visibleFields.map(field => `${field.name} == other.${field.name}`),
    ];
    const equalityLines = ['def ==(other)'];
    comparisons.forEach((comparison, index) => {
        const prefix = index === 0 ? '  ' : '    ';
        const suffix = index === comparisons.length - 1 ? '' : ' &&';
        equalityLines.push(`${prefix}${comparison}${suffix}`);
    });
    equalityLines.push('end');
    equalityLines.push('alias eql? ==');
    sections.push(equalityLines.join('\n'));

    const hashItems = ['self.class', ...visibleFields.map(field => field.name)];
    const hashBody = hashItems.length === 1 ? 'self.class.hash' : wrapAligned('[', hashItems, '].hash');
    sections.push(['def hash', indent(hashBody), 'end'].join('\n'));

    // Documentation header.
    const docLines = [...docs];
    if (visibleFields.length > 0) {
        if (docLines.length > 0) docLines.push('');
        docLines.push('Fields:');
        visibleFields.forEach(field => {
            const fieldDocs = field.docs.length > 0 ? ` — ${field.docs.join(' ')}` : '';
            docLines.push(`- \`${field.name}\` (${field.docType})${fieldDocs}`);
        });
    }

    const header = rubyDocComment(docLines);
    const inheritance = parentClass ? ` < ${parentClass}` : '';
    return `${header}class ${className}${inheritance}\n${indent(sections.join('\n\n'))}\nend`;
}
