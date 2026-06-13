import {
    arrayValueNode,
    booleanValueNode,
    bytesValueNode,
    constantValueNode,
    constantValueNodeFromBytes,
    enumValueNode,
    mapEntryValueNode,
    mapValueNode,
    noneValueNode,
    NumberFormat,
    numberTypeNode,
    numberValueNode,
    publicKeyValueNode,
    setValueNode,
    someValueNode,
    stringValueNode,
    structFieldValueNode,
    structValueNode,
    tupleValueNode,
} from '@codama/nodes';
import { describe, expect, test } from 'vitest';

import { renderValueNode } from '../src';

describe('renderValueNode', () => {
    test('scalars', () => {
        expect(renderValueNode(numberValueNode(42)).render).toBe('42');
        expect(renderValueNode(booleanValueNode(true)).render).toBe('true');
        expect(renderValueNode(booleanValueNode(false)).render).toBe('false');
        expect(renderValueNode(noneValueNode()).render).toBe('nil');
        expect(renderValueNode(someValueNode(numberValueNode(7))).render).toBe('7');
        expect(renderValueNode(stringValueNode("it's")).render).toBe("'it\\'s'");
    });

    test('bytes values', () => {
        expect(renderValueNode(bytesValueNode('base16', '0102')).render).toBe("[1, 2].pack('C*')");
        expect(renderValueNode(bytesValueNode('base16', '')).render).toBe("''.b");
        expect(renderValueNode(bytesValueNode('utf8', 'ab')).render).toBe("[97, 98].pack('C*')");
        expect(renderValueNode(bytesValueNode('base64', 'AQI=')).render).toBe("[1, 2].pack('C*')");
        expect(renderValueNode(bytesValueNode('base58', '21')).render).toBe("[58].pack('C*')");
    });

    test('public keys', () => {
        const { imports, render } = renderValueNode(publicKeyValueNode('11111111111111111111111111111111'));
        expect(render).toBe("Pubkey.from_base58('11111111111111111111111111111111')");
        expect([...imports.imports]).toContain('shared/pubkey');
    });

    test('collections', () => {
        expect(renderValueNode(arrayValueNode([numberValueNode(1), numberValueNode(2)])).render).toBe('[1, 2]');
        expect(renderValueNode(tupleValueNode([numberValueNode(1), stringValueNode('a')])).render).toBe("[1, 'a']");
        expect(renderValueNode(setValueNode([numberValueNode(3)])).render).toBe('Set.new([3])');
        expect(
            renderValueNode(
                mapValueNode([mapEntryValueNode(stringValueNode('k'), numberValueNode(9))]),
            ).render,
        ).toBe("{ 'k' => 9 }");
        expect(
            renderValueNode(
                structValueNode([structFieldValueNode('myField', numberValueNode(1))]),
            ).render,
        ).toBe('{ my_field: 1 }');
    });

    test('constant values', () => {
        expect(renderValueNode(constantValueNodeFromBytes('base16', '6869')).render).toBe(
            "[104, 105].pack('C*')",
        );
        expect(renderValueNode(constantValueNode(numberTypeNode('u32'), numberValueNode(1))).render).toBe(
            "[1, 0, 0, 0].pack('C*')",
        );
        expect(renderValueNode(constantValueNode(numberTypeNode('u16', 'be'), numberValueNode(1))).render).toBe(
            "[0, 1].pack('C*')",
        );
        expect(renderValueNode(constantValueNode(numberTypeNode('i8'), numberValueNode(-1))).render).toBe(
            "[255].pack('C*')",
        );
        // String-typed string constants render as Ruby string literals.
        const stringConstant = constantValueNode(
            { encoding: 'utf8', kind: 'stringTypeNode' } as never,
            stringValueNode('seed'),
        );
        expect(renderValueNode(stringConstant).render).toBe("'seed'");
    });

    test('constant value errors', () => {
        expect(() =>
            renderValueNode(constantValueNode(numberTypeNode('f32' as NumberFormat), numberValueNode(1))),
        ).toThrow('Unsupported constant number format');
        expect(() =>
            renderValueNode(constantValueNode(numberTypeNode('u8'), stringValueNode('nope') as never)),
        ).toThrow('Unsupported constant value type');
    });

    test('enum values', () => {
        expect(renderValueNode(enumValueNode('myEnum', 'someVariant')).render).toBe('MyEnum::SOME_VARIANT');
        expect(
            renderValueNode(
                enumValueNode('myEnum', 'circle', structValueNode([structFieldValueNode('radius', numberValueNode(2))])),
            ).render,
        ).toBe('MyEnum::Circle.new(radius: 2)');
        expect(
            renderValueNode(
                enumValueNode('myEnum', 'point', tupleValueNode([numberValueNode(1), numberValueNode(2)])),
            ).render,
        ).toBe('MyEnum::Point.new(fields: [1, 2])');
        // The node type only allows struct/tuple payloads, but the renderer
        // also degrades gracefully for other value payloads.
        expect(renderValueNode(enumValueNode('myEnum', 'wrap', numberValueNode(5) as never)).render).toBe(
            'MyEnum::Wrap.new(fields: [5])',
        );
        expect([...renderValueNode(enumValueNode('myEnum', 'someVariant')).imports.imports]).toContain(
            'types/my_enum',
        );
    });
});
