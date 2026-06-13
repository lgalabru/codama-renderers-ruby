import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';

import {
    instructionArgumentNode,
    instructionNode,
    numberTypeNode,
    programNode,
    rootNode,
} from '@codama/nodes';
import { visit } from '@codama/visitors-core';
import { afterEach, describe, expect, test } from 'vitest';

import { renderVisitor } from '../src';

const program = programNode({
    instructions: [
        instructionNode({
            arguments: [instructionArgumentNode({ name: 'value', type: numberTypeNode('u8') })],
            name: 'doThing',
        }),
    ],
    name: 'tiny',
    publicKey: '11111111111111111111111111111111',
    version: '1.0.0',
});

describe('renderVisitor', () => {
    const dirs: string[] = [];
    const tempDir = () => {
        const dir = mkdtempSync(join(tmpdir(), 'renderers-ruby-test-'));
        dirs.push(dir);
        return dir;
    };
    afterEach(() => {
        while (dirs.length > 0) rmSync(dirs.pop()!, { force: true, recursive: true });
    });

    test('it writes the generated client to disk', () => {
        const dir = tempDir();
        visit(rootNode(program), renderVisitor(dir, { formatCode: false }));
        expect(existsSync(join(dir, 'tiny.rb'))).toBe(true);
        expect(existsSync(join(dir, 'tiny', 'instructions', 'do_thing.rb'))).toBe(true);
        const content = readFileSync(join(dir, 'tiny', 'instructions', 'do_thing.rb'), 'utf8');
        expect(content).toContain('def self.build_do_thing(value:)');
    });

    test('it deletes the target directory first by default', () => {
        const dir = tempDir();
        const stale = join(dir, 'stale.rb');
        mkdirSync(dir, { recursive: true });
        writeFileSync(stale, '# stale');
        visit(rootNode(program), renderVisitor(dir, { formatCode: false }));
        expect(existsSync(stale)).toBe(false);
    });

    test('it validates the generated Ruby files when formatCode is enabled', () => {
        const dir = tempDir();
        visit(rootNode(program), renderVisitor(dir, { formatCode: true }));
        expect(existsSync(join(dir, 'tiny', 'programs.rb'))).toBe(true);
    });

    test('it reports invalid Ruby files without throwing', () => {
        const dir = tempDir();
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'broken.rb'), 'def broken(; end');
        visit(rootNode(program), renderVisitor(dir, { deleteFolderBeforeRendering: false, formatCode: true }));
        expect(existsSync(join(dir, 'broken.rb'))).toBe(true);
    });

    test('it skips syntax validation when ruby is unavailable', () => {
        const dir = tempDir();
        const path = env.PATH;
        env.PATH = dir; // No ruby executable in an empty temp dir.
        try {
            expect(() => visit(rootNode(program), renderVisitor(dir, { formatCode: true }))).not.toThrow();
        } finally {
            env.PATH = path;
        }
        expect(existsSync(join(dir, 'tiny.rb'))).toBe(true);
    });
});
