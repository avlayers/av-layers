/**
 * Builds the Worker in the current app directory (apps/api, apps/mcp, apps/tiles) as deploy bundles it, into `dist/`,
 * and fails above its cap in `budgets.ts`. The API also fails when classic zod gets in.
 *
 *   pnpm --filter @av/api build
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { budgets } from '../budgets.js';

const name = basename(process.cwd());
if (!Object.hasOwn(budgets.workers, name)) throw new Error(`No Worker budget for ${name}: run from apps/api, apps/mcp or apps/tiles`);
const limit = budgets.workers[name as keyof typeof budgets.workers];

rmSync('dist', { recursive: true, force: true });
const wrangler = spawnSync('wrangler', ['deploy', '--dry-run', '--env', 'staging', '--outdir', 'dist'], { stdio: 'inherit' });
if (wrangler.error) throw wrangler.error;
if (wrangler.status !== 0) process.exit(wrangler.status ?? 1);

const bytes = statSync('dist/index.js').size;
if (bytes > limit) fail(`${name} Worker bundle ${bytes} B exceeds ${limit} B (budgets.ts)`);
if (name === 'api' && readFileSync('dist/index.js', 'utf8').includes('"ZodType"')) {
  fail('Worker bundle includes classic zod: import contract schemas from @av/contracts/zod');
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
