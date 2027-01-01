import type { KnipConfig } from 'knip';

const production = process.argv.includes('--production');
// `~tests/*` (tsconfig.base.json), from each workspace. The knip script reads only the base tsconfig: knip drops
// references across workspaces when a workspace's own tsconfig carries `paths`.
const paths = (root: string) => ({ '~tests/*': [`${root}tests/*`] });

// The normal run finds scripts from package.json and the workflows. A study run by hand from a research doc is an entry
// until its issue closes, then it goes.
const STUDIES = [
  'scripts/seed-stalled.ts', // #401
  'scripts/worker-memory.mjs', // #401
  'scripts/star-profile-study.ts' // #1022
];

// `--production` (entries and files marked `!`) reports exports only tests reach; mark a deliberate test seam `@internal`.
export default {
  workspaces: {
    '.': {
      paths: paths(''),
      // tests/cloudflare-workers.ts: the `cloudflare:workers` alias in vitest.config.ts
      entry: [...(production ? ['scripts/*.{ts,mjs}!'] : STUDIES), 'scripts/masks/check_fine_masks.ts!', 'tests/cloudflare-workers.ts'],
      project: ['scripts/*.{ts,mjs}!', 'scripts/masks/*.ts!', 'scripts/fixtures/**/*.ts', 'tests/**/*.ts'],
      ignoreDependencies: ['@av/solar']
    },
    'apps/api': { paths: paths('../../'), entry: ['test/**/*.ts'], project: ['src/**/*.ts!', 'test/**/*.ts'], ignoreDependencies: ['cloudflare'] },
    'apps/mcp': { paths: paths('../../'), entry: ['test/**/*.ts', 'eval/eval.ts'], project: ['src/**/*.ts!', 'test/**/*.ts', 'eval/**/*.ts'], ignoreDependencies: ['cloudflare', 'wrangler'] }, // wrangler: scripts/worker-build.ts
    'apps/tiles': { paths: paths('../../'), entry: ['test/**/*.ts'], project: ['src/**/*.ts!', 'test/**/*.ts'] },
    'apps/archive': { paths: paths('../../'), entry: [...(production ? ['src/cli.ts!'] : []), 'src/**/*.test.ts'], project: ['src/**/*.ts!'] },
    'apps/batch': { paths: paths('../../'),
      entry: [...(production ? ['src/cli.ts!'] : []), 'src/*/cli.ts!', 'src/whole-domain/derive-worker.ts!', 'src/**/*.test.ts'],
      project: ['src/**/*.ts!']
    },
    'apps/preview': { paths: paths('../../'),
      entry: ['src/index.tsx!', 'src/launches.tsx!', 'launch-worker.ts!', 'src/sw/sw.ts!', 'lift-map-check.ts!'],
      project: ['src/**/*.{ts,tsx}!', '*.ts!', 'test/**/*.ts']
    },
    // `demo.ts` and `@av/sample` are for tests, the demo and screenshots. The deployed app does not contain them.
    'apps/web': { paths: paths('../../'), entry: ['src/main.ts!', 'src/demo.ts', 'test/**/*.test.ts'], project: ['src/**/*.{ts,tsx}!', '!src/demo.ts!', 'test/**/*.ts'] },
    'packages/sample': { paths: paths('../../'), project: ['src/**/*.ts'] },
    'packages/{air,feed,pilot}': { paths: paths('../../'), project: ['src/**/*.ts!', 'test/**/*.ts'] },
    'packages/*': { paths: paths('../../'), project: ['src/**/*.{ts,tsx}!'] }
  },
  ...(production ? { ignoreWorkspaces: ['packages/sample'] } : {}),
  ignoreBinaries: ['uv'],
  includeEntryExports: true,
  ignoreIssues: {
    'packages/forecast/src/column-input.ts': ['types']
  },
  ignoreExportsUsedInFile: production
} satisfies KnipConfig;
