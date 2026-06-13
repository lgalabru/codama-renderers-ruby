import { logError, logWarn } from '@codama/errors';
import { deleteDirectory, writeRenderMapVisitor } from '@codama/renderers-core';
import { rootNodeVisitor, visit } from '@codama/visitors-core';
import { spawnSync } from 'child_process';
import { readdirSync, statSync } from 'fs';
import { join } from 'path';

import { GetRenderMapOptions, getRenderMapVisitor } from './getRenderMapVisitor';

export type RenderOptions = GetRenderMapOptions & {
    deleteFolderBeforeRendering?: boolean;
    formatCode?: boolean;
};

export function renderVisitor(path: string, options: RenderOptions = {}) {
    return rootNodeVisitor(root => {
        // Delete existing generated folder.
        if (options.deleteFolderBeforeRendering ?? true) {
            deleteDirectory(path);
        }

        // Render the new files.
        visit(root, writeRenderMapVisitor(getRenderMapVisitor(options), path));

        // Validate the generated Ruby code, if a Ruby interpreter is available.
        if (options.formatCode ?? true) {
            checkSyntax(path);
        }
    });
}

function findRubyFiles(path: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(path)) {
        const fullPath = join(path, entry);
        if (statSync(fullPath).isDirectory()) {
            out.push(...findRubyFiles(fullPath));
        } else if (entry.endsWith('.rb')) {
            out.push(fullPath);
        }
    }
    return out;
}

function checkSyntax(path: string) {
    for (const file of findRubyFiles(path)) {
        const { stderr, status, error } = spawnSync('ruby', ['-c', file]);
        if (error?.message?.includes('ENOENT')) {
            logWarn('Could not find ruby, skipping syntax validation.');
            return;
        }
        if (status !== 0 && stderr && stderr.length > 0) {
            logError(`(ruby -c) ${stderr.toString()}`);
        }
    }
}
