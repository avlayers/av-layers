import { fileURLToPath } from 'node:url';
import { availableParallelism } from 'node:os';
import { configDefaults, defineConfig } from 'vitest/config';
import { V2_PACKAGES } from './scripts/lint-layers.ts';

const include = ['{packages,apps,scripts,tests}/**/*.test.{ts,tsx}'];
const integration = [
  '{packages,apps,scripts,tests}/**/*.integration.test.ts'
];
// v2 and its packages, run in CI via .github/workflows/web.yml.
const web = [
  `{apps/web,packages/{${V2_PACKAGES.flat().join(',')}}}/**/*.test.{ts,tsx}`,
  'scripts/skies.test.ts'
];
// These share one page with the whole app (apps/web/test/app.ts).
const webApp = ['apps/web/test/*.test.{ts,tsx}'];
const webIntegration = ['scripts/alps*.integration.test.ts'];
// These Node tests can share imports. Keep mock-heavy app tests and product config reloads in fresh workers.
const shared = [
  '{apps/archive,packages/{client,forecast,records,soaring,solar,thermodynamics,versions}}/**/*.test.ts',
  'packages/contracts/src/!(products).test.ts'
];
// Measure the full solver only when competing test workers have finished.
const timing = ['packages/xc/src/xc.test.ts'];
const unit = { testTimeout: 10_000, hookTimeout: 30_000 };
const slow = { testTimeout: 30_000, hookTimeout: 30_000 };

export default defineConfig({
  resolve: { alias: [
    { find: /^~tests\//, replacement: fileURLToPath(new URL('./tests/', import.meta.url)) },
    { find: /^cloudflare:workers$/, replacement: fileURLToPath(new URL('./tests/cloudflare-workers.ts', import.meta.url)) }
  ] },
  test: {
    // Every test starts from real globals, env and spies.
    unstubGlobals: true,
    unstubEnvs: true,
    restoreMocks: true,
    maxWorkers: Math.min(8, availableParallelism()),
    projects: [
      {
        extends: true,
        test: { name: 'unit', include, exclude: [...configDefaults.exclude, ...integration, ...web, ...shared, ...timing], ...unit }
      },
      {
        extends: true,
        test: { name: 'unit-shared', include: shared, exclude: [...configDefaults.exclude, ...integration, ...web], isolate: false, ...unit }
      },
      { extends: true, test: { name: 'unit-timing', include: timing, sequence: { groupOrder: 1 }, ...unit } },
      {
        extends: true,
        test: {
          name: 'web',
          include: web,
          exclude: [...configDefaults.exclude, ...webApp],
          isolate: false,
          setupFiles: ['apps/web/test/web-setup.ts'],
          ...unit
        }
      },
      {
        extends: true,
        test: {
          name: 'web-app',
          include: webApp,
          environment: 'happy-dom',
          isolate: false,
          setupFiles: ['apps/web/test/setup.ts'],
          // A page makes much garbage that dies young.
          execArgv: ['--max-semi-space-size=128'],
          ...unit
        }
      },
      {
        extends: true,
        test: { name: 'integration', include: integration, exclude: [...configDefaults.exclude, ...webIntegration], ...slow }
      },
      // Vitest sorts by project name. Start the two long Alpine builds before the many web-app files.
      { extends: true, test: { name: 'web-alps', include: webIntegration, ...slow } }
    ]
  }
});
