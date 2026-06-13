import { logWarn } from '@codama/errors';
import {
    AccountNode,
    camelCase,
    getAllInstructionsWithSubs,
    InstructionAccountNode,
    InstructionNode,
    isNode,
    parseDocs,
    pascalCase,
    PdaNode,
    PdaSeedNode,
    ProgramNode,
    resolveNestedTypeNode,
    snakeCase,
    structTypeNodeFromInstructionArgumentNodes,
    VALUE_NODES,
} from '@codama/nodes';
import { addToRenderMap, createRenderMap, mergeRenderMaps } from '@codama/renderers-core';
import {
    extendVisitor,
    LinkableDictionary,
    NodeStack,
    pipe,
    recordLinkablesOnFirstVisitVisitor,
    recordNodeStackVisitor,
    staticVisitor,
    visit,
} from '@codama/visitors-core';

import { getTypeManifestVisitor } from './getTypeManifestVisitor';
import { ImportMap } from './ImportMap';
import { renderValueNode } from './renderValueNodeVisitor';
import {
    getDiscriminatorConstants,
    getImportFromFactory,
    indent,
    LinkOverrides,
    render,
    replaceValue,
    rubyDocComment,
    rubyStringLiteral,
    screamingSnakeCase,
} from './utils';

export type GetRenderMapOptions = {
    linkOverrides?: LinkOverrides;
    renderParentInstructions?: boolean;
};

export function getRenderMapVisitor(options: GetRenderMapOptions = {}) {
    const linkables = new LinkableDictionary();
    const stack = new NodeStack();
    let program: ProgramNode | null = null;

    const renderParentInstructions = options.renderParentInstructions ?? false;
    const getImportFrom = getImportFromFactory(options.linkOverrides ?? {});

    const programDir = () => snakeCase(program?.name ?? 'generated');
    const moduleName = () => pascalCase(program?.name ?? 'generated');
    const newTypeManifestVisitor = (manifestOptions: { parentName?: string | null; topLevel?: boolean } = {}) =>
        getTypeManifestVisitor({ getImportFrom, programName: programDir(), ...manifestOptions });

    return pipe(
        staticVisitor(() => createRenderMap(), {
            keys: ['rootNode', 'programNode', 'instructionNode', 'accountNode', 'definedTypeNode'],
        }),
        v =>
            extendVisitor(v, {
                visitAccount(node) {
                    const typeManifest = visit(node, newTypeManifestVisitor());
                    const imports = new ImportMap().mergeWith(typeManifest.imports).add('shared/borsh');

                    // Discriminator constants.
                    const fields = resolveNestedTypeNode(node.data).fields;
                    const discriminatorConstants = getDiscriminatorConstants({
                        discriminatorNodes: node.discriminators ?? [],
                        fields,
                        getImportFrom,
                        prefix: node.name,
                    });
                    imports.mergeWith(discriminatorConstants.imports);

                    // PDA helper.
                    const pda = node.pda ? linkables.get([...stack.getPath(), node.pda]) : undefined;
                    let pdaHelper = '';
                    if (pda) {
                        const helper = renderPdaHelper(node, pda);
                        pdaHelper = helper.render;
                        imports.mergeWith(helper.imports);
                    }

                    const body = [
                        discriminatorConstants.render,
                        ...typeManifest.nestedDefinitions,
                        typeManifest.definition,
                        pdaHelper,
                    ]
                        .filter(Boolean)
                        .join('\n\n');

                    return createRenderMap(`${programDir()}/accounts/${snakeCase(node.name)}.rb`, {
                        content: render('accountsPage.njk', {
                            body: indent(body),
                            moduleName: moduleName(),
                            requires: imports.toString('accounts'),
                        }),
                    });
                },

                visitDefinedType(node) {
                    const typeManifest = visit(node, newTypeManifestVisitor());
                    const imports = new ImportMap()
                        .mergeWith(typeManifest.imports)
                        .add('shared/borsh')
                        .remove(`types/${snakeCase(node.name)}`);

                    const body = [...typeManifest.nestedDefinitions, typeManifest.definition]
                        .filter(Boolean)
                        .join('\n\n');

                    return createRenderMap(`${programDir()}/types/${snakeCase(node.name)}.rb`, {
                        content: render('definedTypesPage.njk', {
                            body: indent(body),
                            moduleName: moduleName(),
                            requires: imports.toString('types'),
                        }),
                    });
                },

                visitInstruction(node) {
                    const imports = new ImportMap().add(['shared/borsh', 'programs']);

                    // Account and argument name conflicts.
                    const conflicts = getConflictsForInstructionAccountsAndArgs(node);
                    if (conflicts.length > 0) {
                        logWarn(
                            `[Ruby] Accounts and args of instruction [${node.name}] have the following ` +
                                `conflicting attributes [${conflicts.join(', ')}]. ` +
                                `Thus, the conflicting arguments will be suffixed with "_arg". ` +
                                'You may want to rename the conflicting attributes.',
                        );
                    }

                    // Discriminator constants.
                    const discriminatorConstants = getDiscriminatorConstants({
                        discriminatorNodes: node.discriminators ?? [],
                        fields: node.arguments,
                        getImportFrom,
                        prefix: node.name,
                    });
                    imports.mergeWith(discriminatorConstants.imports);

                    // Instruction data class.
                    const dataClassName = `${pascalCase(node.name)}InstructionData`;
                    const struct = structTypeNodeFromInstructionArgumentNodes(node.arguments);
                    const typeManifest = visit(
                        struct,
                        newTypeManifestVisitor({ parentName: dataClassName, topLevel: true }),
                    );
                    imports.mergeWith(typeManifest.imports);

                    // Builder function.
                    const builder = renderInstructionBuilder(node, dataClassName, conflicts, imports);

                    const body = [
                        discriminatorConstants.render,
                        ...typeManifest.nestedDefinitions,
                        typeManifest.definition,
                        builder,
                    ]
                        .filter(Boolean)
                        .join('\n\n');

                    return createRenderMap(`${programDir()}/instructions/${snakeCase(node.name)}.rb`, {
                        content: render('instructionsPage.njk', {
                            body: indent(body),
                            moduleName: moduleName(),
                            requires: imports.toString('instructions'),
                        }),
                    });
                },

                visitProgram(node, { self }) {
                    program = node;
                    const dir = programDir();
                    const instructions = getAllInstructionsWithSubs(node, { leavesOnly: !renderParentInstructions });

                    let renders = mergeRenderMaps([
                        ...node.accounts.map(account => visit(account, self)),
                        ...node.definedTypes.map(type => visit(type, self)),
                        ...instructions.map(ix => visit(ix, self)),
                    ]);

                    // Program file (program ID, AccountMeta and Instruction classes).
                    renders = addToRenderMap(renders, `${dir}/programs.rb`, {
                        content: render('programsPage.njk', {
                            moduleName: moduleName(),
                            program: node,
                            programName: snakeCase(node.name),
                        }),
                    });

                    // Errors.
                    if (node.errors.length > 0) {
                        const errors = [...node.errors]
                            .sort((a, b) => a.code - b.code)
                            .map(error => ({
                                code: error.code,
                                constName: screamingSnakeCase(error.name),
                                messageLiteral: rubyStringLiteral(error.message),
                            }));
                        renders = addToRenderMap(renders, `${dir}/errors.rb`, {
                            content: render('errorsPage.njk', {
                                errors,
                                moduleName: moduleName(),
                                programName: dir,
                            }),
                        });
                    }

                    // Shared runtime.
                    renders = addToRenderMap(renders, `${dir}/shared/errors.rb`, {
                        content: render('sharedErrorsPage.njk', { moduleName: moduleName(), programName: dir }),
                    });
                    renders = addToRenderMap(renders, `${dir}/shared/borsh.rb`, {
                        content: render('sharedBorshPage.njk', { moduleName: moduleName(), programName: dir }),
                    });
                    renders = addToRenderMap(renders, `${dir}/shared/pubkey.rb`, {
                        content: render('sharedPubkeyPage.njk', { moduleName: moduleName(), programName: dir }),
                    });
                    renders = addToRenderMap(renders, `${dir}/shared/pda.rb`, {
                        content: render('sharedPdaPage.njk', { moduleName: moduleName(), programName: dir }),
                    });

                    // Root require file.
                    const requires = [
                        `${dir}/shared/errors`,
                        `${dir}/shared/borsh`,
                        `${dir}/shared/pubkey`,
                        `${dir}/shared/pda`,
                        `${dir}/programs`,
                        ...(node.errors.length > 0 ? [`${dir}/errors`] : []),
                        ...node.definedTypes.map(type => `${dir}/types/${snakeCase(type.name)}`),
                        ...node.accounts.map(account => `${dir}/accounts/${snakeCase(account.name)}`),
                        ...instructions.map(ix => `${dir}/instructions/${snakeCase(ix.name)}`),
                    ];
                    renders = addToRenderMap(renders, `${dir}.rb`, {
                        content: render('rootMod.njk', { requires }),
                    });

                    program = null;
                    return renders;
                },

                visitRoot(node, { self }) {
                    return mergeRenderMaps([node.program, ...node.additionalPrograms].map(p => visit(p, self)));
                },
            }),
        v => recordNodeStackVisitor(v, stack),
        v => recordLinkablesOnFirstVisitVisitor(v, linkables),
    );

    /** Renders the `find_<account>_address` PDA helper for an account with a linked PDA. */
    function renderPdaHelper(account: AccountNode, pda: PdaNode): { imports: ImportMap; render: string } {
        const imports = new ImportMap().add(['shared/pda', 'shared/borsh', 'programs']);
        const params: string[] = [];
        const seedLines: string[] = [];

        pda.seeds.forEach((seed: PdaSeedNode) => {
            if (isNode(seed, 'variablePdaSeedNode')) {
                const param = snakeCase(seed.name);
                params.push(`${param}:`);
                const resolvedType = resolveNestedTypeNode(seed.type);
                if (isNode(resolvedType, 'publicKeyTypeNode')) {
                    seedLines.push(`seeds << ${param}.to_bytes`);
                } else if (isNode(resolvedType, 'stringTypeNode') && isNode(seed.type, 'stringTypeNode')) {
                    seedLines.push(`seeds << ${param}`);
                } else {
                    const manifest = visit(seed.type, newTypeManifestVisitor());
                    imports.mergeWith(manifest.imports);
                    seedLines.push('writer = Borsh::Writer.new');
                    seedLines.push(replaceValue(manifest.encode, param));
                    seedLines.push('seeds << writer.to_bytes');
                }
                return;
            }
            // Constant seeds.
            if (isNode(seed.value, 'programIdValueNode')) {
                seedLines.push('seeds << PROGRAM_ID.to_bytes');
                return;
            }
            const value = renderValueNode(seed.value, getImportFrom);
            imports.mergeWith(value.imports);
            const resolvedType = resolveNestedTypeNode(seed.type);
            if (
                (isNode(resolvedType, 'stringTypeNode') || isNode(resolvedType, 'bytesTypeNode')) &&
                !isNode(seed.type, ['fixedSizeTypeNode', 'sizePrefixTypeNode'])
            ) {
                seedLines.push(`seeds << ${value.render}`);
            } else if (isNode(resolvedType, 'publicKeyTypeNode')) {
                seedLines.push(`seeds << ${value.render}.to_bytes`);
            } else {
                const manifest = visit(seed.type, newTypeManifestVisitor());
                imports.mergeWith(manifest.imports);
                seedLines.push('writer = Borsh::Writer.new');
                seedLines.push(replaceValue(manifest.encode, value.render));
                seedLines.push('seeds << writer.to_bytes');
            }
        });

        const docs = rubyDocComment([
            `Finds the PDA for the \`${account.name}\` account.`,
            '',
            'Returns a `[Pubkey, Integer]` tuple of the PDA address and bump seed.',
        ]);
        const signature =
            params.length > 0
                ? `def self.find_${snakeCase(account.name)}_address(${params.join(', ')})`
                : `def self.find_${snakeCase(account.name)}_address`;
        const lines = [signature, '  seeds = []', ...seedLines.map(line => indent(line))];
        lines.push('  Pda.find_program_address(seeds, PROGRAM_ID)');
        lines.push('end');
        return { imports, render: `${docs}${lines.join('\n')}` };
    }

    /** Renders the `build_<instruction>` module function. */
    function renderInstructionBuilder(
        node: InstructionNode,
        dataClassName: string,
        conflicts: string[],
        imports: ImportMap,
    ): string {
        type BuilderArg = { defaultValue: string | null; fieldName: string; paramName: string };

        const builderArgs: BuilderArg[] = [];
        node.arguments.forEach(argument => {
            const hasValueDefault = !!argument.defaultValue && isNode(argument.defaultValue, VALUE_NODES);
            const omitted = hasValueDefault && argument.defaultValueStrategy === 'omitted';
            if (omitted) return;
            let defaultValue: string | null = null;
            if (hasValueDefault) {
                const rendered = renderValueNode(argument.defaultValue!, getImportFrom);
                imports.mergeWith(rendered.imports);
                defaultValue = rendered.render;
            }
            const paramName = conflicts.includes(argument.name)
                ? snakeCase(camelCase(`${argument.name}Arg`))
                : snakeCase(argument.name);
            builderArgs.push({ defaultValue, fieldName: snakeCase(argument.name), paramName });
        });

        // Remaining accounts that map to an instruction argument.
        const remainingAccounts = (node.remainingAccounts ?? []).filter(remaining =>
            isNode(remaining.value, 'argumentValueNode'),
        );

        // Parameters. Required keyword arguments come first, then the ones
        // with a default (Ruby style: optional keyword parameters last).
        const allParams: string[] = [
            ...node.accounts.map(account =>
                account.isOptional ? `${snakeCase(account.name)}: nil` : `${snakeCase(account.name)}:`,
            ),
            ...builderArgs.map(arg =>
                arg.defaultValue === null ? `${arg.paramName}:` : `${arg.paramName}: ${arg.defaultValue}`,
            ),
            ...remainingAccounts.map(
                remaining => `${snakeCase((remaining.value as { name: string }).name)}: []`,
            ),
        ];
        const params: string[] = [
            ...allParams.filter(param => param.endsWith(':')),
            ...allParams.filter(param => !param.endsWith(':')),
        ];

        // Documentation.
        const docLines = [...parseDocs(node.docs)];
        if (docLines.length === 0) docLines.push(`Builds a \`${node.name}\` instruction.`);
        if (node.accounts.length > 0) {
            docLines.push('');
            docLines.push('Accounts:');
            node.accounts.forEach((account, index) => {
                docLines.push(`${index}. \`${snakeCase(account.name)}\`${accountFlagsDoc(account)}`);
            });
        }

        // Body.
        const body: string[] = ['accounts = []'];
        node.accounts.forEach(account => {
            const param = snakeCase(account.name);
            const isSigner = account.isSigner === true;
            const meta = `AccountMeta.new(pubkey: ${param}, is_signer: ${isSigner}, is_writable: ${account.isWritable})`;
            if (!account.isOptional) {
                body.push(`accounts << ${meta}`);
            } else if (node.optionalAccountStrategy === 'omitted') {
                body.push(`accounts << ${meta} unless ${param}.nil?`);
            } else {
                body.push(
                    `accounts << AccountMeta.optional(${param}, is_signer: ${isSigner}, is_writable: ${account.isWritable})`,
                );
            }
        });
        remainingAccounts.forEach(remaining => {
            const param = snakeCase((remaining.value as { name: string }).name);
            const flags: string[] = [];
            if (remaining.isSigner === true) flags.push('is_signer: true');
            if ((remaining as { isWritable?: boolean }).isWritable === true) flags.push('is_writable: true');
            const fromArgs = flags.length > 0 ? `, ${flags.join(', ')}` : '';
            body.push(`accounts.concat(${param}.map { |account| AccountMeta.from(account${fromArgs}) })`);
        });

        const newArgs = builderArgs.map(arg => `${arg.fieldName}: ${arg.paramName}`);
        const newCall = newArgs.length > 0 ? `(${newArgs.join(', ')})` : '';
        const dataLine = `data = ${dataClassName}.new${newCall}.to_bytes`;
        if (dataLine.length <= 100) {
            body.push(dataLine);
        } else {
            body.push(`data = ${dataClassName}.new(\n${newArgs.map(arg => `  ${arg}`).join(',\n')}\n).to_bytes`);
        }
        body.push('Instruction.new(program_id: PROGRAM_ID, accounts: accounts, data: data)');

        // Signature.
        const fnName = `build_${snakeCase(node.name)}`;
        let signature: string;
        if (params.length === 0) {
            signature = `def self.${fnName}`;
        } else if (params.length <= 3) {
            signature = `def self.${fnName}(${params.join(', ')})`;
        } else {
            signature = `def self.${fnName}(\n${params.map(p => `  ${p},`).join('\n').replace(/,$/, '')}\n)`;
        }

        return [`${rubyDocComment(docLines)}${signature}`, ...body.map(line => indent(line)), 'end'].join('\n');
    }
}

function accountFlagsDoc(account: InstructionAccountNode): string {
    const flags: string[] = [];
    if (account.isWritable) flags.push('writable');
    if (account.isSigner === true) flags.push('signer');
    if (account.isSigner === 'either') flags.push('optional signer');
    if (account.isOptional) flags.push('optional');
    return flags.length > 0 ? ` (${flags.join(', ')})` : '';
}

function getConflictsForInstructionAccountsAndArgs(instruction: InstructionNode): string[] {
    const allNames = [
        ...instruction.accounts.map(account => account.name),
        ...instruction.arguments.map(argument => argument.name),
    ];
    const duplicates = allNames.filter((e, i, a) => a.indexOf(e) !== i);
    return [...new Set(duplicates)];
}
