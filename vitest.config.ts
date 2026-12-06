import { availableParallelism } from 'node:os';
import { configDefaults, defineConfig } from 'vitest/config';

const include = ['{packages,apps,scripts,tests}/**/*.test.{ts,tsx}'];
const integration = [
  '{packages,apps,scripts,tests}/**/*.integration.test.ts',
  'apps/api/test/{runtime,wind-data}.test.ts',
  'apps/batch/src/{archive,cli,raster-pool,render,whole-domain-v5,wind-data}.test.ts',
  'apps/batch/src/whole-domain/derive-pool.test.ts',
  'scripts/sample-preview.test.ts'
];

export default defineConfig({
  test: {
    testTimeout: 30_000,
    // Every test starts from real globals, env and spies.
    unstubGlobals: true,
    unstubEnvs: true,
    restoreMocks: true,
    maxWorkers: Math.min(8, availableParallelism()),
    projects: [
      { extends: true, test: { name: 'unit', include, exclude: [...configDefaults.exclude, ...integration] } },
      { extends: true, test: { name: 'integration', include: integration } }
    ]
  }
});
