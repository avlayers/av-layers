import { fileURLToPath } from 'node:url';
import { availableParallelism } from 'node:os';
import { configDefaults, defineConfig } from 'vitest/config';

const include = ['{packages,apps,scripts,tests}/**/*.test.{ts,tsx}'];
const integration = [
  '{packages,apps,scripts,tests}/**/*.integration.test.ts'
];

export default defineConfig({
  resolve: { alias: [{ find: /^~tests\//, replacement: fileURLToPath(new URL('./tests/', import.meta.url)) }] },
  test: {
    // Every test starts from real globals, env and spies.
    unstubGlobals: true,
    unstubEnvs: true,
    restoreMocks: true,
    maxWorkers: Math.min(8, availableParallelism()),
    projects: [
      { extends: true, test: { name: 'unit', include, exclude: [...configDefaults.exclude, ...integration], testTimeout: 10_000, hookTimeout: 30_000 } },
      { extends: true, test: { name: 'integration', include: integration, testTimeout: 30_000, hookTimeout: 30_000 } }
    ]
  }
});
