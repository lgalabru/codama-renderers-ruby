import {
    accountNode,
    argumentValueNode,
    constantPdaSeedNode,
    constantPdaSeedNodeFromString,
    definedTypeNode,
    enumTypeNode,
    enumEmptyVariantTypeNode,
    fieldDiscriminatorNode,
    instructionAccountNode,
    instructionArgumentNode,
    instructionNode,
    instructionRemainingAccountsNode,
    numberTypeNode,
    numberValueNode,
    pdaLinkNode,
    pdaNode,
    programIdValueNode,
    programNode,
    publicKeyTypeNode,
    publicKeyValueNode,
    rootNode,
    stringTypeNode,
    structFieldTypeNode,
    structTypeNode,
    variablePdaSeedNode,
} from '@codama/nodes';
import { getFromRenderMap } from '@codama/renderers-core';
import { visit } from '@codama/visitors-core';
import { describe, expect, test } from 'vitest';

import { getRenderMapVisitor } from '../src';

const program = programNode({
    accounts: [
        accountNode({
            data: structTypeNode([
                structFieldTypeNode({ name: 'authority', type: publicKeyTypeNode() }),
                structFieldTypeNode({ name: 'amount', type: numberTypeNode('u64') }),
            ]),
            discriminators: [],
            name: 'counter',
            pda: pdaLinkNode('counter'),
        }),
    ],
    definedTypes: [
        definedTypeNode({
            name: 'state',
            type: enumTypeNode([enumEmptyVariantTypeNode('off'), enumEmptyVariantTypeNode('on')]),
        }),
    ],
    errors: [],
    instructions: [
        instructionNode({
            accounts: [
                instructionAccountNode({ isSigner: true, isWritable: true, name: 'authority' }),
                instructionAccountNode({ isSigner: false, isWritable: true, name: 'counter' }),
            ],
            arguments: [
                instructionArgumentNode({
                    defaultValue: numberValueNode(1),
                    defaultValueStrategy: 'omitted',
                    name: 'discriminator',
                    type: numberTypeNode('u8'),
                }),
                instructionArgumentNode({ name: 'increment', type: numberTypeNode('u32') }),
            ],
            discriminators: [fieldDiscriminatorNode('discriminator')],
            name: 'increment',
        }),
    ],
    name: 'counterProgram',
    pdas: [
        pdaNode({
            name: 'counter',
            seeds: [
                constantPdaSeedNodeFromString('utf8', 'counter'),
                variablePdaSeedNode('authority', publicKeyTypeNode()),
            ],
        }),
    ],
    publicKey: '11111111111111111111111111111111',
    version: '1.0.0',
});

describe('getRenderMapVisitor', () => {
    const renderMap = visit(rootNode(program), getRenderMapVisitor());
    const content = (key: string) => getFromRenderMap(renderMap, key).content;

    test('it renders all expected files', () => {
        const keys = [
            'counter_program.rb',
            'counter_program/programs.rb',
            'counter_program/shared/borsh.rb',
            'counter_program/shared/pubkey.rb',
            'counter_program/shared/pda.rb',
            'counter_program/accounts/counter.rb',
            'counter_program/types/state.rb',
            'counter_program/instructions/increment.rb',
        ];
        keys.forEach(key => expect(renderMap.has(key), `missing ${key}`).toBe(true));
    });

    test('it renders the program id', () => {
        expect(content('counter_program/programs.rb')).toContain(
            "PROGRAM_ID = Pubkey.from_base58('11111111111111111111111111111111')",
        );
        expect(content('counter_program/programs.rb')).toContain('module CounterProgram');
    });

    test('it renders a PDA helper for accounts with a linked PDA', () => {
        const account = content('counter_program/accounts/counter.rb');
        expect(account).toContain('def self.find_counter_address(authority:)');
        expect(account).toContain("seeds << 'counter'");
        expect(account).toContain('seeds << authority.to_bytes');
        expect(account).toContain('Pda.find_program_address(seeds, PROGRAM_ID)');
    });

    test('it renders scalar enums as modules with integer constants', () => {
        const state = content('counter_program/types/state.rb');
        expect(state).toContain('module State');
        expect(state).toContain('OFF = 0');
        expect(state).toContain('ON = 1');
    });

    test('it renders instruction discriminators and builders', () => {
        const instruction = content('counter_program/instructions/increment.rb');
        expect(instruction).toContain('INCREMENT_DISCRIMINATOR = 1');
        expect(instruction).toContain('def self.build_increment(authority:, counter:, increment:)');
        expect(instruction).toContain('writer.u8(1)');
        expect(instruction).toContain('writer.u32(@increment)');
        expect(instruction).toContain('AccountMeta.new(pubkey: authority, is_signer: true, is_writable: true)');
    });
});

describe('getRenderMapVisitor edge cases', () => {
    test('it suffixes conflicting account/argument names with _arg', () => {
        const conflicting = programNode({
            instructions: [
                instructionNode({
                    accounts: [instructionAccountNode({ isSigner: false, isWritable: true, name: 'amount' })],
                    arguments: [instructionArgumentNode({ name: 'amount', type: numberTypeNode('u64') })],
                    name: 'withConflict',
                }),
            ],
            name: 'conflictProgram',
            publicKey: '11111111111111111111111111111111',
            version: '1.0.0',
        });
        const renderMap = visit(rootNode(conflicting), getRenderMapVisitor());
        const instruction = getFromRenderMap(renderMap, 'conflict_program/instructions/with_conflict.rb').content;
        expect(instruction).toContain('def self.build_with_conflict(amount:, amount_arg:)');
        expect(instruction).toContain('amount: amount_arg');
    });

    test('it renders omitted optional accounts and writable remaining accounts', () => {
        const omitted = programNode({
            instructions: [
                instructionNode({
                    accounts: [
                        instructionAccountNode({
                            isOptional: true,
                            isSigner: false,
                            isWritable: false,
                            name: 'maybe',
                        }),
                    ],
                    name: 'withOmitted',
                    optionalAccountStrategy: 'omitted',
                    remainingAccounts: [
                        instructionRemainingAccountsNode(argumentValueNode('extras'), { isWritable: true }),
                    ],
                }),
            ],
            name: 'omittedProgram',
            publicKey: '11111111111111111111111111111111',
            version: '1.0.0',
        });
        const renderMap = visit(rootNode(omitted), getRenderMapVisitor());
        const instruction = getFromRenderMap(renderMap, 'omitted_program/instructions/with_omitted.rb').content;
        expect(instruction).toContain('unless maybe.nil?');
        expect(instruction).toContain('AccountMeta.from(account, is_writable: true)');
    });

    test('it renders PDA helpers with encoded and constant seeds', () => {
        const pdaProgram = programNode({
            accounts: [
                accountNode({
                    data: structTypeNode([
                        structFieldTypeNode({ name: 'value', type: numberTypeNode('u8') }),
                    ]),
                    name: 'counter',
                    pda: pdaLinkNode('counter'),
                }),
            ],
            name: 'pdaProgram',
            pdas: [
                pdaNode({
                    name: 'counter',
                    seeds: [
                        constantPdaSeedNode(numberTypeNode('u64'), numberValueNode(42)),
                        constantPdaSeedNode(publicKeyTypeNode(), publicKeyValueNode('11111111111111111111111111111111')),
                        constantPdaSeedNode(stringTypeNode('utf8'), programIdValueNode()),
                        variablePdaSeedNode('index', numberTypeNode('u64')),
                        variablePdaSeedNode('name', stringTypeNode('utf8')),
                    ],
                }),
            ],
            publicKey: '11111111111111111111111111111111',
            version: '1.0.0',
        });
        const renderMap = visit(rootNode(pdaProgram), getRenderMapVisitor());
        const account = getFromRenderMap(renderMap, 'pda_program/accounts/counter.rb').content;
        expect(account).toContain('def self.find_counter_address(index:, name:)');
        // Constant number seed: encoded through a Borsh writer.
        expect(account).toContain('writer.u64(42)');
        // Constant pubkey seed: raw bytes.
        expect(account).toContain("seeds << Pubkey.from_base58('11111111111111111111111111111111').to_bytes");
        // programId constant seed.
        expect(account).toContain('seeds << PROGRAM_ID.to_bytes');
        // Variable number seed: encoded through a Borsh writer.
        expect(account).toContain('writer.u64(index)');
        // Variable string seed: appended directly.
        expect(account).toContain('seeds << name');
    });

    test('it accepts the renderParentInstructions option', () => {
        const renderMap = visit(rootNode(program), getRenderMapVisitor({ renderParentInstructions: true }));
        expect(renderMap.has('counter_program/instructions/increment.rb')).toBe(true);
    });
});
