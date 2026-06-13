import { env } from 'node:process';

import { configDefaults, defineConfig } from 'vitest/config';

export type Platform = 'browser' | 'node' | 'react-native';

export default defineConfig({
    test: {
        coverage: {
            include: ['src/**'],
            provider: 'v8',
            thresholds: {
                // Lines/statements/functions must stay >= 90%. Branches are
                // pinned to the highest honestly reachable value (96.3% at
                // the time of writing): the remaining misses are defensive
                // fallbacks against node shapes that @codama/nodes cannot
                // currently produce (e.g. the multi-child merge fallback in
                // getTypeManifestVisitor) and platform guards in render.ts.
                branches: 95,
                functions: 90,
                lines: 90,
                statements: 90,
            },
        },
        projects: [getVitestConfig('node')],
    },
});

export function getVitestConfig(platform: Platform) {
    return defineConfig({
        define: {
            __BROWSER__: `${platform === 'browser'}`,
            __ESM__: 'true',
            __NODEJS__: `${platform === 'node'}`,
            __REACTNATIVE__: `${platform === 'react-native'}`,
            __TEST__: 'true',
            __VERSION__: `"${env.npm_package_version}"`,
        },
        test: {
            environment: platform === 'browser' ? 'happy-dom' : 'node',
            exclude: [...configDefaults.exclude, '**/e2e/**'],
            name: platform,
        },
    });
}
