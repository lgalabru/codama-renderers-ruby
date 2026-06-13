import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ProgramNode, rootNode } from '@codama/nodes';
import { getFromRenderMap } from '@codama/renderers-core';
import { visit } from '@codama/visitors-core';
import { describe, expect, test } from 'vitest';

import { getRenderMapVisitor } from '../src';

function loadFixtureProgram(fixture: string): ProgramNode {
    const idl = JSON.parse(readFileSync(join(__dirname, '..', 'e2e', fixture, 'idl.json'), 'utf8')) as {
        program: ProgramNode;
    };
    return idl.program;
}

describe('e2e fixture IDLs', () => {
    test.each(['dummy', 'system', 'memo', 'pump-fun', 'kitchen-sink'])('it renders the %s fixture', fixture => {
        const program = loadFixtureProgram(fixture);
        const renderMap = visit(rootNode(program), getRenderMapVisitor());
        const keys = [...renderMap.keys()];
        expect(keys.length).toBeGreaterThan(5);
        // Every program emits the shared runtime and a root require file.
        const dir = keys.find(key => key.endsWith('/programs.rb'))!.replace('/programs.rb', '');
        ['shared/borsh.rb', 'shared/pubkey.rb', 'shared/pda.rb', 'shared/errors.rb'].forEach(shared => {
            expect(keys).toContain(`${dir}/${shared}`);
        });
        expect(keys).toContain(`${dir}.rb`);
        // Every generated page carries the module declaration or requires.
        keys.forEach(key => {
            expect(getFromRenderMap(renderMap, key).content).toContain('frozen_string_literal: true');
        });
    });

    test('it renders both programs of a root node with additional programs', () => {
        const memo = loadFixtureProgram('memo');
        const dummy = loadFixtureProgram('dummy');
        const renderMap = visit(rootNode(memo, [dummy]), getRenderMapVisitor());
        expect(renderMap.has('memo/programs.rb')).toBe(true);
        expect(renderMap.has('dummy/programs.rb')).toBe(true);
    });

    test('it renders the kitchen-sink data enum and errors', () => {
        const renderMap = visit(rootNode(loadFixtureProgram('kitchen-sink')), getRenderMapVisitor());
        const mode = getFromRenderMap(renderMap, 'kitchen_sink/types/mode.rb').content;
        expect(mode).toContain('class Mode');
        expect(mode).toContain('class Active < Mode');
        expect(mode).toContain('VARIANT_INDEX = 1');
        expect(mode).toContain('unknown variant index');
        const errors = getFromRenderMap(renderMap, 'kitchen_sink/errors.rb').content;
        expect(errors).toContain('INVALID_AUTHORITY = 6000');
        expect(errors).toContain('def self.from_code(code)');
    });

    test('it renders remainder strings and remaining accounts for the memo fixture', () => {
        const renderMap = visit(rootNode(loadFixtureProgram('memo')), getRenderMapVisitor());
        const addMemo = getFromRenderMap(renderMap, 'memo/instructions/add_memo.rb').content;
        expect(addMemo).toContain('reader.remainder_str');
        expect(addMemo).toContain('signers: []');
        expect(addMemo).toContain('AccountMeta.from(account, is_signer: true)');
    });

    test('it renders anchor discriminators for the pump-fun fixture', () => {
        const renderMap = visit(rootNode(loadFixtureProgram('pump-fun')), getRenderMapVisitor());
        const buy = getFromRenderMap(renderMap, 'pump/instructions/buy.rb').content;
        expect(buy).toContain("BUY_DISCRIMINATOR = [102, 6, 61, 18, 1, 218, 235, 234].pack('C*').freeze");
        const bondingCurve = getFromRenderMap(renderMap, 'pump/accounts/bonding_curve.rb').content;
        expect(bondingCurve).toContain('class BondingCurve');
    });
});
