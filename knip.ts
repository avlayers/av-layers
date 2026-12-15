import type { KnipConfig } from 'knip';

// `--production` (entries and files marked `!`) reports exports only tests reach; mark a deliberate test seam `@internal`.
export default {
  workspaces: {
    '.': {
      entry: ['scripts/*.{ts,mjs}!', 'scripts/masks/check_fine_masks.ts!'],
      project: ['scripts/*.{ts,mjs}!', 'scripts/masks/*.ts!', 'scripts/fixtures/**/*.ts', 'tests/**/*.ts'],
      ignoreDependencies: ['@av/solar']
    },
    'apps/api': { entry: ['test/**/*.ts'], project: ['src/**/*.ts!', 'test/**/*.ts'] },
    'apps/archive': { entry: ['src/cli.ts!', 'src/**/*.test.ts'], project: ['src/**/*.ts!'] },
    'apps/batch': {
      entry: ['src/cli.ts!', 'src/*/cli.ts!', 'src/raster-worker.ts!', 'src/whole-domain/derive-worker.ts!', 'src/**/*.test.ts'],
      project: ['src/**/*.ts!']
    },
    'apps/preview': {
      entry: ['src/index.tsx!', 'src/launches.tsx!', 'launch-worker.ts!', 'src/env.d.ts!', 'src/windgram-fixtures.ts!', 'src/sw/sw.ts!', 'src/features/raster/tile-remap.worker.ts!', 'lift-map-check.ts!'],
      project: ['src/**/*.{ts,tsx}!', '*.ts!']
    },
    'packages/*': { project: ['src/**/*.ts!', '!src/windgram-test-fixture.ts!'] }
  },
  ignoreBinaries: ['uv'],
  includeEntryExports: true,
  ignoreIssues: {
    'packages/forecast/src/column-input.ts': ['types']
  },
  ignoreExportsUsedInFile: process.argv.includes('--production')
} satisfies KnipConfig;
