import { dirname as pathDirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { camelCase, kebabCase, pascalCase, snakeCase, titleCase } from '@codama/nodes';
import nunjucks, { ConfigureOptions as NunJucksOptions } from 'nunjucks';

/** Renders an array of doc lines as Ruby `#` comments. */
export function rubyDocComment(docs: string[]): string {
    if (docs.length <= 0) return '';
    return docs.map(doc => `# ${doc}`.trimEnd()).join('\n') + '\n';
}

/** Escapes a string into a single-quoted Ruby string literal. */
export function rubyStringLiteral(value: string): string {
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** Renders raw bytes as a Ruby binary string expression. */
export function rubyBytesLiteral(bytes: Uint8Array): string {
    if (bytes.length === 0) return "''.b";
    return `[${Array.from(bytes).join(', ')}].pack('C*')`;
}

/** SCREAMING_SNAKE_CASE used for Ruby constants. */
export function screamingSnakeCase(value: string): string {
    return snakeCase(value).toUpperCase();
}

/** Indents every non-empty line of the given text by `level` levels of two spaces. */
export function indent(text: string, level: number = 1): string {
    const prefix = '  '.repeat(level);
    return text
        .split('\n')
        .map(line => (line.trim() === '' ? '' : `${prefix}${line}`))
        .join('\n');
}

export const render = (template: string, context?: object, options?: NunJucksOptions): string => {
    // @ts-expect-error import.meta will be used in the right environment.
    const dirname = __ESM__ ? pathDirname(fileURLToPath(import.meta.url)) : __dirname;
    const templates = __TEST__ ? join(dirname, '..', '..', 'public', 'templates') : join(dirname, 'templates'); // Path to templates from bundled output file.
    const env = nunjucks.configure(templates, { autoescape: false, trimBlocks: true, ...options });
    env.addFilter('pascalCase', pascalCase);
    env.addFilter('camelCase', camelCase);
    env.addFilter('snakeCase', snakeCase);
    env.addFilter('kebabCase', kebabCase);
    env.addFilter('titleCase', titleCase);
    return env.render(template, context);
};
