import { TypeManifest } from './getTypeManifestVisitor';

/**
 * Tracks the `require_relative` statements needed by a generated Ruby file.
 *
 * Imports are stored as paths relative to the generated program directory
 * (e.g. `shared/borsh`, `types/my_type`, `programs`, `errors`). When rendering,
 * the directory of the current file is provided so that the correct number of
 * `../` segments can be prepended.
 */
export class ImportMap {
    protected readonly _imports: Set<string> = new Set();

    get imports(): Set<string> {
        return this._imports;
    }

    add(imports: Set<string> | string[] | string): ImportMap {
        const newImports = typeof imports === 'string' ? [imports] : imports;
        newImports.forEach(i => this._imports.add(i));
        return this;
    }

    remove(imports: Set<string> | string[] | string): ImportMap {
        const importsToRemove = typeof imports === 'string' ? [imports] : imports;
        importsToRemove.forEach(i => this._imports.delete(i));
        return this;
    }

    mergeWith(...others: ImportMap[]): ImportMap {
        others.forEach(other => this.add(other._imports));
        return this;
    }

    mergeWithManifest(manifest: TypeManifest): ImportMap {
        return this.mergeWith(manifest.imports);
    }

    isEmpty(): boolean {
        return this._imports.size === 0;
    }

    /**
     * Renders the imports as `require_relative` statements, relative to the
     * directory (inside the generated program folder) of the current file.
     * E.g. `fromDir = 'accounts'` turns `shared/borsh` into `../shared/borsh`.
     */
    toString(fromDir: string = ''): string {
        if (this._imports.size === 0) return '';
        const depth = fromDir === '' ? 0 : fromDir.split('/').length;
        const prefix = '../'.repeat(depth);
        return [...this._imports]
            .sort()
            .map(i => `require_relative '${prefix}${i}'`)
            .join('\n');
    }
}
