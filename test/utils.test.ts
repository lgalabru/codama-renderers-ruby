import {
    bytesValueNode,
    constantDiscriminatorNode,
    constantValueNode,
    constantValueNodeFromBytes,
    definedTypeLinkNode,
    fieldDiscriminatorNode,
    instructionArgumentNode,
    numberTypeNode,
    numberValueNode,
    pdaLinkNode,
    programLinkNode,
    sizeDiscriminatorNode,
} from '@codama/nodes';
import { describe, expect, test } from 'vitest';

import { ImportMap, TypeManifest } from '../src';
import {
    getBytesFromBytesValueNode,
    getDiscriminatorConstants,
    getImportFromFactory,
    indent,
    render,
    rubyBlock,
    rubyBytesLiteral,
    rubyDocComment,
    rubyStringLiteral,
    screamingSnakeCase,
    wrapAligned,
} from '../src/utils';

describe('ImportMap', () => {
    test('add, remove, merge and render', () => {
        const map = new ImportMap().add('shared/borsh').add(['programs', 'shared/borsh']);
        expect(map.isEmpty()).toBe(false);
        map.remove('programs');
        map.remove(['nonexistent']);
        expect([...map.imports]).toEqual(['shared/borsh']);
        expect(map.toString()).toBe("require_relative 'shared/borsh'");
        expect(map.toString('instructions')).toBe("require_relative '../shared/borsh'");
        expect(new ImportMap().toString()).toBe('');
        expect(new ImportMap().isEmpty()).toBe(true);
    });

    test('mergeWith and mergeWithManifest', () => {
        const other = new ImportMap().add('types/foo');
        const manifest = { imports: new ImportMap().add('types/bar') } as TypeManifest;
        const map = new ImportMap().mergeWith(other).mergeWithManifest(manifest);
        expect([...map.imports].sort()).toEqual(['types/bar', 'types/foo']);
    });
});

describe('render utils', () => {
    test('rubyDocComment', () => {
        expect(rubyDocComment([])).toBe('');
        expect(rubyDocComment(['Hello', ''])).toBe('# Hello\n#\n');
    });

    test('rubyStringLiteral escapes quotes and backslashes', () => {
        expect(rubyStringLiteral("a'b\\c")).toBe("'a\\'b\\\\c'");
    });

    test('rubyBytesLiteral', () => {
        expect(rubyBytesLiteral(Uint8Array.from([]))).toBe("''.b");
        expect(rubyBytesLiteral(Uint8Array.from([1, 255]))).toBe("[1, 255].pack('C*')");
    });

    test('screamingSnakeCase', () => {
        expect(screamingSnakeCase('myFieldName')).toBe('MY_FIELD_NAME');
    });

    test('indent', () => {
        expect(indent('a\n\nb', 2)).toBe('    a\n\n    b');
    });

    test('render resolves templates from public/templates in tests', () => {
        const content = render('sharedErrorsPage.njk', { moduleName: 'Foo', programName: 'foo' });
        expect(content).toContain('module Foo');
        expect(content).toContain('class Error < StandardError; end');
    });
});

describe('structClass utils', () => {
    test('rubyBlock renders single-line and multi-line forms', () => {
        expect(rubyBlock('writer.vec({{VAL}})', 'item', 'writer.u8(item)')).toBe(
            'writer.vec({{VAL}}) { |item| writer.u8(item) }',
        );
        expect(rubyBlock('call', '', 'short')).toBe('call { short }');
        const multi = rubyBlock('writer.vec({{VAL}})', 'item', 'first\nsecond');
        expect(multi).toBe('writer.vec({{VAL}}) do |item|\n  first\n  second\nend');
        const noParams = rubyBlock('call', '', 'a\nb');
        expect(noParams).toBe('call do\n  a\n  b\nend');
    });

    test('wrapAligned wraps long item lists', () => {
        const items = ['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc'];
        expect(wrapAligned('attr_reader ', items, '', 40)).toBe(
            'attr_reader aaaaaaaaaa, bbbbbbbbbb,\n            cccccccccc',
        );
        expect(wrapAligned('[', ['a', 'b'], '].hash')).toBe('[a, b].hash');
    });
});

describe('codecs', () => {
    test('decodes every supported encoding', () => {
        expect(getBytesFromBytesValueNode(bytesValueNode('utf8', 'ab'))).toEqual(Uint8Array.from([97, 98]));
        expect(getBytesFromBytesValueNode(bytesValueNode('base16', '0a0b'))).toEqual(Uint8Array.from([10, 11]));
        expect(getBytesFromBytesValueNode(bytesValueNode('base58', '21'))).toEqual(Uint8Array.from([58]));
        expect(getBytesFromBytesValueNode(bytesValueNode('base64', 'AQI='))).toEqual(Uint8Array.from([1, 2]));
    });
});

describe('linkOverrides', () => {
    const nodes = {
        accountLinkNode: { kind: 'accountLinkNode', name: 'foo' },
        definedTypeLinkNode: definedTypeLinkNode('foo'),
        instructionLinkNode: { kind: 'instructionLinkNode', name: 'foo' },
        pdaLinkNode: pdaLinkNode('foo'),
        programLinkNode: programLinkNode('foo'),
        resolverValueNode: { kind: 'resolverValueNode', name: 'foo' },
    } as const;

    test('it returns defaults when no override matches', () => {
        const getImportFrom = getImportFromFactory({});
        expect(getImportFrom(nodes.accountLinkNode as never)).toBe('generatedAccounts');
        expect(getImportFrom(nodes.definedTypeLinkNode)).toBe('generatedTypes');
        expect(getImportFrom(nodes.instructionLinkNode as never)).toBe('generatedInstructions');
        expect(getImportFrom(nodes.pdaLinkNode)).toBe('generatedAccounts');
        expect(getImportFrom(nodes.programLinkNode)).toBe('generatedPrograms');
        expect(getImportFrom(nodes.resolverValueNode as never)).toBe('hooked');
    });

    test('it honors overrides per kind', () => {
        const getImportFrom = getImportFromFactory({
            accounts: { foo: 'a' },
            definedTypes: { foo: 'b' },
            instructions: { foo: 'c' },
            pdas: { foo: 'd' },
            programs: { foo: 'e' },
            resolvers: { foo: 'f' },
        });
        expect(getImportFrom(nodes.accountLinkNode as never)).toBe('a');
        expect(getImportFrom(nodes.definedTypeLinkNode)).toBe('b');
        expect(getImportFrom(nodes.instructionLinkNode as never)).toBe('c');
        expect(getImportFrom(nodes.pdaLinkNode)).toBe('d');
        expect(getImportFrom(nodes.programLinkNode)).toBe('e');
        expect(getImportFrom(nodes.resolverValueNode as never)).toBe('f');
    });

    test('it throws on unexpected node kinds', () => {
        const getImportFrom = getImportFromFactory({});
        expect(() => getImportFrom({ kind: 'unknownNode', name: 'foo' } as never)).toThrow();
    });
});

describe('getDiscriminatorConstants', () => {
    const getImportFrom = getImportFromFactory({});

    test('field discriminators render frozen constants from default values', () => {
        const fields = [
            instructionArgumentNode({
                defaultValue: numberValueNode(7),
                defaultValueStrategy: 'omitted',
                name: 'discriminator',
                type: numberTypeNode('u8'),
            }),
        ];
        const { render: rendered } = getDiscriminatorConstants({
            discriminatorNodes: [fieldDiscriminatorNode('discriminator')],
            fields,
            getImportFrom,
            prefix: 'myInstruction',
        });
        expect(rendered).toBe('MY_INSTRUCTION_DISCRIMINATOR = 7');
    });

    test('field discriminators without a matching default are skipped', () => {
        const { render: rendered } = getDiscriminatorConstants({
            discriminatorNodes: [fieldDiscriminatorNode('missing'), sizeDiscriminatorNode(8)],
            fields: [instructionArgumentNode({ name: 'other', type: numberTypeNode('u8') })],
            getImportFrom,
            prefix: 'myInstruction',
        });
        expect(rendered).toBe('');
    });

    test('constant discriminators are numbered after the first and frozen when mutable', () => {
        const constants = [
            constantDiscriminatorNode(constantValueNodeFromBytes('base16', '0102')),
            constantDiscriminatorNode(constantValueNode(numberTypeNode('u16'), numberValueNode(3)), 2),
        ];
        const { render: rendered } = getDiscriminatorConstants({
            discriminatorNodes: constants,
            fields: [],
            getImportFrom,
            prefix: 'thing',
        });
        expect(rendered).toContain("THING_DISCRIMINATOR = [1, 2].pack('C*').freeze");
        // Constant discriminators render their value node: a bare number value
        // stays an immutable integer literal and is not frozen.
        expect(rendered).toContain('THING_DISCRIMINATOR_2 = 3');
    });
});
