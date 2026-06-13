import {
    accountNode,
    amountTypeNode,
    arrayTypeNode,
    booleanTypeNode,
    bytesTypeNode,
    definedTypeLinkNode,
    definedTypeNode,
    enumEmptyVariantTypeNode,
    enumStructVariantTypeNode,
    enumTupleVariantTypeNode,
    enumTypeNode,
    fixedCountNode,
    fixedSizeTypeNode,
    mapTypeNode,
    NumberFormat,
    numberTypeNode,
    numberValueNode,
    optionTypeNode,
    prefixedCountNode,
    publicKeyTypeNode,
    remainderCountNode,
    remainderOptionTypeNode,
    setTypeNode,
    sizePrefixTypeNode,
    stringTypeNode,
    structFieldTypeNode,
    structTypeNode,
    tupleTypeNode,
    zeroableOptionTypeNode,
} from '@codama/nodes';
import { visit } from '@codama/visitors-core';
import { describe, expect, test } from 'vitest';

import { getTypeManifestVisitor, TypeManifest } from '../src';
import { getImportFromFactory } from '../src/utils';

function manifest(node: Parameters<typeof visit>[0], options: { parentName?: string; topLevel?: boolean } = {}) {
    const visitor = getTypeManifestVisitor({
        getImportFrom: getImportFromFactory({}),
        programName: 'my_program',
        ...options,
    });
    return visit(node as never, visitor as never) as TypeManifest;
}

describe('numbers and booleans', () => {
    test.each([
        ['u8', 'reader.u8', 'writer.u8({{VAL}})', 'Integer'],
        ['u128', 'reader.u128', 'writer.u128({{VAL}})', 'Integer'],
        ['i64', 'reader.i64', 'writer.i64({{VAL}})', 'Integer'],
        ['f32', 'reader.f32', 'writer.f32({{VAL}})', 'Float'],
        ['shortU16', 'reader.short_u16', 'writer.short_u16({{VAL}})', 'Integer'],
    ] as [NumberFormat, string, string, string][])('it renders %s', (format, decode, encode, docType) => {
        const m = manifest(numberTypeNode(format));
        expect(m.decode).toBe(decode);
        expect(m.encode).toBe(encode);
        expect(m.docType).toBe(docType);
    });

    test('it rejects big-endian numbers', () => {
        expect(() => manifest(numberTypeNode('u32', 'be'))).toThrow('Number endianness not supported');
    });

    test('it rejects number formats without a Borsh method', () => {
        expect(() => manifest(numberTypeNode('u24' as NumberFormat))).toThrow('Number format not supported');
    });

    test('it renders u8 booleans and rejects other sizes', () => {
        expect(manifest(booleanTypeNode()).decode).toBe('reader.bool');
        expect(() => manifest(booleanTypeNode(numberTypeNode('u32')))).toThrow('Bool size not supported');
    });

    test('it unwraps nested number types (amount)', () => {
        expect(manifest(amountTypeNode(numberTypeNode('u64'), 9, 'SOL')).decode).toBe('reader.u64');
    });
});

describe('strings and bytes', () => {
    test('fixed size', () => {
        const str = manifest(fixedSizeTypeNode(stringTypeNode('utf8'), 5));
        expect(str.encode).toBe('writer.fixed_str({{VAL}}, 5)');
        expect(str.decode).toBe('reader.read(5)');
        const bytes = manifest(fixedSizeTypeNode(bytesTypeNode(), 8));
        expect(bytes.encode).toBe('writer.fixed_bytes({{VAL}}, 8)');
    });

    test('size prefixed', () => {
        const u32Str = manifest(sizePrefixTypeNode(stringTypeNode('utf8'), numberTypeNode('u32')));
        expect(u32Str.encode).toBe('writer.str({{VAL}})');
        expect(u32Str.decode).toBe('reader.str');
        const u16Str = manifest(sizePrefixTypeNode(stringTypeNode('utf8'), numberTypeNode('u16')));
        expect(u16Str.encode).toBe('writer.str({{VAL}}, :u16)');
        expect(u16Str.decode).toBe('reader.str(:u16)');
        const u16Bytes = manifest(sizePrefixTypeNode(bytesTypeNode(), numberTypeNode('u16')));
        expect(u16Bytes.encode).toBe('writer.prefixed_bytes({{VAL}}, :u16)');
        expect(u16Bytes.decode).toBe('reader.read(reader.u16)');
        const u32Bytes = manifest(sizePrefixTypeNode(bytesTypeNode(), numberTypeNode('u32')));
        expect(u32Bytes.encode).toBe('writer.prefixed_bytes({{VAL}})');
    });

    test('remainder', () => {
        expect(manifest(stringTypeNode('utf8')).decode).toBe('reader.remainder_str');
        expect(manifest(bytesTypeNode()).decode).toBe('reader.remainder');
        expect(manifest(bytesTypeNode()).encode).toBe('writer.raw({{VAL}})');
    });
});

describe('options', () => {
    test('u8 and custom prefixes', () => {
        const u8 = manifest(optionTypeNode(numberTypeNode('u64')));
        expect(u8.decode).toBe('reader.option { reader.u64 }');
        expect(u8.encode).toContain('writer.option({{VAL}})');
        expect(u8.docType).toBe('Integer | nil');
        const u32 = manifest(optionTypeNode(numberTypeNode('u64'), { prefix: numberTypeNode('u32') }));
        expect(u32.decode).toBe('reader.option(:u32) { reader.u64 }');
        expect(u32.encode).toContain('writer.option({{VAL}}, :u32)');
    });

    test('fixed options and exotic option nodes are unsupported', () => {
        expect(() => manifest(optionTypeNode(numberTypeNode('u64'), { fixed: true }))).toThrow(
            'Fixed options are not supported',
        );
        expect(() => manifest(remainderOptionTypeNode(numberTypeNode('u8')))).toThrow();
        expect(() => manifest(zeroableOptionTypeNode(numberTypeNode('u8')))).toThrow();
    });
});

describe('collections', () => {
    test('arrays with fixed, remainder and prefixed counts', () => {
        const fixed = manifest(arrayTypeNode(numberTypeNode('i32'), fixedCountNode(3)));
        expect(fixed.decode).toBe('reader.array(3) { reader.i32 }');
        expect(fixed.encode).toContain('writer.array({{VAL}}, 3)');
        const remainder = manifest(arrayTypeNode(numberTypeNode('u8'), remainderCountNode()));
        expect(remainder.decode).toBe('reader.until_eof { reader.u8 }');
        const u16 = manifest(arrayTypeNode(numberTypeNode('u8'), prefixedCountNode(numberTypeNode('u16'))));
        expect(u16.decode).toBe('reader.vec(:u16) { reader.u8 }');
        expect(u16.encode).toContain('writer.vec({{VAL}}, :u16)');
        const u32 = manifest(arrayTypeNode(numberTypeNode('u8'), prefixedCountNode(numberTypeNode('u32'))));
        expect(u32.decode).toBe('reader.vec { reader.u8 }');
    });

    test('sets with fixed, remainder and prefixed counts', () => {
        const fixed = manifest(setTypeNode(numberTypeNode('u8'), fixedCountNode(2)));
        expect(fixed.decode).toBe('Set.new(reader.array(2) { reader.u8 })');
        expect(fixed.encode).toContain('writer.array({{VAL}}.to_a, 2)');
        const remainder = manifest(setTypeNode(numberTypeNode('u8'), remainderCountNode()));
        expect(remainder.decode).toBe('Set.new(reader.until_eof { reader.u8 })');
        const u16 = manifest(setTypeNode(numberTypeNode('u8'), prefixedCountNode(numberTypeNode('u16'))));
        expect(u16.decode).toBe('Set.new(reader.vec(:u16) { reader.u8 })');
        const u32 = manifest(setTypeNode(numberTypeNode('u8'), prefixedCountNode(numberTypeNode('u32'))));
        expect(u32.decode).toBe('Set.new(reader.vec { reader.u8 })');
        expect(u32.docType).toBe('Set<Integer>');
    });

    test('maps with fixed, remainder and prefixed counts', () => {
        const key = sizePrefixTypeNode(stringTypeNode('utf8'), numberTypeNode('u32'));
        const fixed = manifest(mapTypeNode(key, numberTypeNode('u8'), fixedCountNode(2)));
        expect(fixed.decode).toBe('reader.array(2) { [reader.str, reader.u8] }.to_h');
        expect(fixed.encode).toContain('writer.map({{VAL}}, format: nil, expected: 2)');
        const remainder = manifest(mapTypeNode(key, numberTypeNode('u8'), remainderCountNode()));
        expect(remainder.decode).toBe('reader.until_eof { [reader.str, reader.u8] }.to_h');
        expect(remainder.encode).toContain('writer.map({{VAL}}, format: nil)');
        const u16 = manifest(mapTypeNode(key, numberTypeNode('u8'), prefixedCountNode(numberTypeNode('u16'))));
        expect(u16.decode).toBe('reader.map(:u16) { [reader.str, reader.u8] }');
        expect(u16.encode).toContain('writer.map({{VAL}}, format: :u16)');
        const u32 = manifest(mapTypeNode(key, numberTypeNode('u8'), prefixedCountNode(numberTypeNode('u32'))));
        expect(u32.decode).toBe('reader.map { [reader.str, reader.u8] }');
        expect(u32.docType).toBe('Hash<String, Integer>');
    });

    test('tuples', () => {
        const m = manifest(tupleTypeNode([numberTypeNode('u8'), publicKeyTypeNode()]));
        expect(m.decode).toBe('[reader.u8, reader.pubkey]');
        expect(m.encode).toBe('writer.u8({{VAL}}[0])\nwriter.pubkey({{VAL}}[1])');
        expect(m.docType).toBe('[Integer, Pubkey]');
    });
});

describe('pubkeys and links', () => {
    test('public keys', () => {
        const m = manifest(publicKeyTypeNode());
        expect(m.decode).toBe('reader.pubkey');
        expect([...m.imports.imports]).toContain('shared/pubkey');
    });

    test('defined type links', () => {
        const m = manifest(definedTypeLinkNode('myType'));
        expect(m.decode).toBe('MyType.deserialize(reader)');
        expect(m.encode).toBe('MyType.serialize(writer, {{VAL}})');
        expect([...m.imports.imports]).toContain('types/my_type');
    });

    test('defined type links honor import overrides', () => {
        const visitor = getTypeManifestVisitor({
            getImportFrom: getImportFromFactory({ definedTypes: { myType: 'hooked/my_type' } }),
        });
        const m = visit(definedTypeLinkNode('myType') as never, visitor as never) as TypeManifest;
        expect([...m.imports.imports]).toContain('hooked/my_type');
    });
});

describe('structs, enums and defined types', () => {
    test('structs and enums require a parent name', () => {
        expect(() => manifest(structTypeNode([]))).toThrow('Struct type must have a parent name');
        expect(() => manifest(enumTypeNode([enumEmptyVariantTypeNode('a')]))).toThrow(
            'Enum type must have a parent name',
        );
    });

    test('nested structs are hoisted as nested definitions', () => {
        const m = manifest(
            structTypeNode([structFieldTypeNode({ name: 'value', type: numberTypeNode('u8') })]),
            { parentName: 'Inner', topLevel: false },
        );
        expect(m.definition).toBe('');
        expect(m.nestedDefinitions.join('\n')).toContain('class Inner');
        expect(m.decode).toBe('Inner.deserialize(reader)');
        expect(m.encode).toBe('{{VAL}}.serialize(writer)');
    });

    test('scalar enums render integer-constant modules', () => {
        const node = definedTypeNode({
            name: 'direction',
            type: enumTypeNode([enumEmptyVariantTypeNode('up'), enumEmptyVariantTypeNode('down')]),
        });
        const m = manifest(node);
        expect(m.definition).toContain('module Direction');
        expect(m.definition).toContain('UP = 0');
        expect(m.definition).toContain('DOWN = 1');
        expect(m.docType).toBe('Integer');
    });

    test('nested scalar enums are hoisted as nested definitions', () => {
        const m = manifest(enumTypeNode([enumEmptyVariantTypeNode('on')]), {
            parentName: 'Toggle',
            topLevel: false,
        });
        expect(m.definition).toBe('');
        expect(m.nestedDefinitions.join('\n')).toContain('module Toggle');
    });

    test('data enums render variant subclasses with custom size prefixes', () => {
        const node = definedTypeNode({
            name: 'shape',
            type: enumTypeNode(
                [
                    enumEmptyVariantTypeNode('none'),
                    enumStructVariantTypeNode(
                        'circle',
                        structTypeNode([structFieldTypeNode({ name: 'radius', type: numberTypeNode('u32') })]),
                    ),
                    enumTupleVariantTypeNode('point', tupleTypeNode([numberTypeNode('i16'), numberTypeNode('i16')])),
                ],
                { size: numberTypeNode('u16') },
            ),
        });
        const m = manifest(node);
        expect(m.definition).toContain('class Shape');
        expect(m.definition).toContain('class None < Shape');
        expect(m.definition).toContain('class Circle < Shape');
        expect(m.definition).toContain('class Point < Shape');
        expect(m.definition).toContain('variant_index = reader.u16');
        expect(m.definition).toContain('writer.u16(2)');
        expect(m.definition).toContain('fields[:fields] = [reader.i16, reader.i16]');
    });

    test('nested data enums are hoisted as nested definitions', () => {
        const m = manifest(enumTypeNode([enumEmptyVariantTypeNode('a'), enumEmptyVariantTypeNode('b')]), {
            parentName: 'Choice',
            topLevel: false,
        });
        expect(m.definition).toBe('');
        // Two empty variants still make a scalar enum; force a data enum:
        const data = manifest(
            enumTypeNode([
                enumEmptyVariantTypeNode('a'),
                enumTupleVariantTypeNode('b', tupleTypeNode([numberTypeNode('u8')])),
            ]),
            { parentName: 'Choice', topLevel: false },
        );
        expect(data.definition).toBe('');
        expect(data.nestedDefinitions.join('\n')).toContain('class Choice');
    });

    test('defined types that alias simple codecs render a module wrapper', () => {
        const node = definedTypeNode({ name: 'lamports', type: numberTypeNode('u64') });
        const m = manifest(node);
        expect(m.definition).toContain('module Lamports');
        expect(m.definition).toContain('def self.serialize(writer, value)');
        expect(m.decode).toBe('Lamports.deserialize(reader)');
        expect(m.encode).toBe('Lamports.serialize(writer, {{VAL}})');
    });

    test('accounts with a size render a SIZE constant', () => {
        const node = accountNode({
            data: structTypeNode([structFieldTypeNode({ name: 'value', type: numberTypeNode('u64') })]),
            name: 'thing',
            size: 8,
        });
        const m = manifest(node);
        expect(m.definition).toContain('SIZE = 8');
        expect(m.definition).toContain('class Thing');
    });

    test('struct fields with defaults render keyword defaults and omitted fields', () => {
        const node = definedTypeNode({
            name: 'config',
            type: structTypeNode([
                structFieldTypeNode({
                    defaultValue: numberValueNode(3),
                    defaultValueStrategy: 'omitted',
                    name: 'tag',
                    type: numberTypeNode('u8'),
                }),
                structFieldTypeNode({
                    defaultValue: numberValueNode(42),
                    name: 'rate',
                    type: numberTypeNode('u16'),
                }),
            ]),
        });
        const m = manifest(node);
        expect(m.definition).toContain('def initialize(rate: 42)');
        expect(m.definition).toContain('writer.u8(3)');
        expect(m.definition).not.toContain('attr_reader :tag');
    });
});
