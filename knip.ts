import type { KnipConfig } from 'knip';

const production = process.argv.includes('--production');
// `~tests/*` (tsconfig.base.json), from each workspace. The knip script reads only the base tsconfig: knip drops
// references across workspaces when a workspace's own tsconfig carries `paths`.
const paths = (root: string) => ({ '~tests/*': [`${root}tests/*`] });

// `--production` (entries and files marked `!`) reports exports only tests reach; mark a deliberate test seam `@internal`.
export default {
  workspaces: {
    '.': {
      paths: paths(''),
      entry: ['scripts/*.{ts,mjs}!', 'scripts/masks/check_fine_masks.ts!'],
      project: ['scripts/*.{ts,mjs}!', 'scripts/masks/*.ts!', 'scripts/fixtures/**/*.ts', 'tests/**/*.ts'],
      ignoreDependencies: ['@av/solar']
    },
    'apps/api': { paths: paths('../../'), entry: ['test/**/*.ts'], project: ['src/**/*.ts!', 'test/**/*.ts'] },
    'apps/mcp': { paths: paths('../../'), entry: ['test/**/*.ts'], project: ['src/**/*.ts!', 'test/**/*.ts'], ignoreDependencies: ['cloudflare'] },
    'apps/tiles': { paths: paths('../../'), entry: ['test/**/*.ts'], project: ['src/**/*.ts!', 'test/**/*.ts'] },
    'apps/archive': { paths: paths('../../'), entry: [...(production ? ['src/cli.ts!'] : []), 'src/**/*.test.ts'], project: ['src/**/*.ts!'] },
    'apps/batch': { paths: paths('../../'),
      entry: [...(production ? ['src/cli.ts!'] : []), 'src/*/cli.ts!', 'src/whole-domain/derive-worker.ts!', 'src/**/*.test.ts'],
      project: ['src/**/*.ts!']
    },
    'apps/preview': { paths: paths('../../'),
      entry: ['src/index.tsx!', 'src/launches.tsx!', 'launch-worker.ts!', 'src/windgram-fixtures.ts!', 'src/sw/sw.ts!', 'lift-map-check.ts!'],
      project: ['src/**/*.{ts,tsx}!', '*.ts!']
    },
    // `demo.ts` runs the app on the invented week of `@av/sample`; nothing of either is in the live app.
    'apps/web': { paths: paths('../../'), entry: ['src/main.ts!', 'src/demo.ts', 'test/**/*.test.ts'], project: ['src/**/*.{ts,tsx}!', '!src/demo.ts!', 'test/**/*.ts'] },
    'packages/sample': { paths: paths('../../'), project: ['src/**/*.ts'] },
    'packages/{feed,pilot,sky}': { paths: paths('../../'), project: ['src/**/*.ts!', 'test/**/*.ts'] },
    'packages/*': { paths: paths('../../'), project: ['src/**/*.{ts,tsx}!'] }
  },
  // The sample is for tests, the demo and screenshots only.
  ...(production ? { ignoreWorkspaces: ['packages/sample'] } : {}),
  ignoreBinaries: ['uv'],
  includeEntryExports: true,
  ignoreIssues: {
    'packages/forecast/src/column-input.ts': ['types']
  },
  ignoreExportsUsedInFile: production
} satisfies KnipConfig;
