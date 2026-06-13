import {
    ConstantDiscriminatorNode,
    DiscriminatorNode,
    FieldDiscriminatorNode,
    InstructionArgumentNode,
    isNode,
    isNodeFilter,
    StructFieldTypeNode,
    VALUE_NODES,
} from '@codama/nodes';

import { ImportMap } from '../ImportMap';
import { renderValueNode } from '../renderValueNodeVisitor';
import { GetImportFromFunction } from './linkOverrides';
import { screamingSnakeCase } from './render';

type Fragment = { imports: ImportMap; render: string };

/**
 * Appends `.freeze` to rendered constant values that would otherwise be
 * mutable (byte strings, arrays, hashes). Immutable literals (integers,
 * strings frozen by the magic comment) are left untouched to avoid
 * redundant freezes.
 */
function freezeIfMutable(render: string): string {
    const isMutable = render.endsWith(".pack('C*')") || render.startsWith('[') || render.startsWith('{');
    return isMutable ? `${render}.freeze` : render;
}

function mergeFragments(fragments: Fragment[], merge: (parts: string[]) => string): Fragment {
    const imports = fragments.reduce((acc, frag) => acc.mergeWith(frag.imports), new ImportMap());
    const render = merge(fragments.map(frag => frag.render));
    return { imports, render };
}

/**
 * Renders module-level Ruby constants for the discriminators of an account or instruction.
 * E.g. `TRANSFER_SOL_DISCRIMINATOR = 2` or `BONDING_CURVE_DISCRIMINATOR = [23, ...].pack('C*')`.
 */
export function getDiscriminatorConstants(scope: {
    discriminatorNodes: DiscriminatorNode[];
    fields: InstructionArgumentNode[] | StructFieldTypeNode[];
    getImportFrom: GetImportFromFunction;
    prefix: string;
}): Fragment {
    const fragments = scope.discriminatorNodes
        .map(node => getDiscriminatorConstant(node, scope))
        .filter(Boolean) as Fragment[];

    return mergeFragments(fragments, r => r.join('\n'));
}

function getDiscriminatorConstant(
    discriminatorNode: DiscriminatorNode,
    scope: {
        discriminatorNodes: DiscriminatorNode[];
        fields: InstructionArgumentNode[] | StructFieldTypeNode[];
        getImportFrom: GetImportFromFunction;
        prefix: string;
    },
): Fragment | null {
    switch (discriminatorNode.kind) {
        case 'constantDiscriminatorNode':
            return getConstantDiscriminatorConstant(discriminatorNode, scope);
        case 'fieldDiscriminatorNode':
            return getFieldDiscriminatorConstant(discriminatorNode, scope);
        default:
            return null;
    }
}

function getConstantDiscriminatorConstant(
    discriminatorNode: ConstantDiscriminatorNode,
    scope: {
        discriminatorNodes: DiscriminatorNode[];
        getImportFrom: GetImportFromFunction;
        prefix: string;
    },
): Fragment {
    const { discriminatorNodes, getImportFrom, prefix } = scope;

    const index = discriminatorNodes.filter(isNodeFilter('constantDiscriminatorNode')).indexOf(discriminatorNode);
    const suffix = index <= 0 ? '' : `_${index + 1}`;

    const name = screamingSnakeCase(`${prefix}_discriminator${suffix}`);
    const value = renderValueNode(discriminatorNode.constant.value, getImportFrom);
    return { imports: value.imports, render: `${name} = ${freezeIfMutable(value.render)}` };
}

function getFieldDiscriminatorConstant(
    discriminatorNode: FieldDiscriminatorNode,
    scope: {
        fields: InstructionArgumentNode[] | StructFieldTypeNode[];
        getImportFrom: GetImportFromFunction;
        prefix: string;
    },
): Fragment | null {
    const { fields, prefix, getImportFrom } = scope;

    const field = fields.find(f => f.name === discriminatorNode.name);
    if (!field || !field.defaultValue || !isNode(field.defaultValue, VALUE_NODES)) {
        return null;
    }

    const name = screamingSnakeCase(`${prefix}_${discriminatorNode.name}`);
    const value = renderValueNode(field.defaultValue, getImportFrom);
    return { imports: value.imports, render: `${name} = ${freezeIfMutable(value.render)}` };
}
