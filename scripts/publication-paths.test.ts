import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { PRODUCER_SOURCE_PATHS } from '../apps/batch/src/identity.js';
import { FORECAST_WORKFLOW_PATHS, PUBLICATION_PATHS, PUBLISHER_SCRIPTS, SERVING_CLIENT_PATHS } from './publication-workflow.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
/** Static and dynamic imports, plus files located with `new URL('./x', import.meta.url)` (workers, data). */
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bnew URL\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
const SOURCE = /\.(?:[cm]?[jt]s)$/;

function resolveImport(from: string, specifier: string): string {
  const path = normalize(join(dirname(from), specifier));
  const ts = path.replace(/\.js$/, '.ts');
  return path.endsWith('.js') && existsSync(join(ROOT, ts)) ? ts : path;
}
function imports(path: string): string[] {
  return [...readFileSync(join(ROOT, path), 'utf8').matchAll(IMPORT)].map(match => resolveImport(path, match[1]!));
}
function files(directory: string): string[] {
  return readdirSync(join(ROOT, directory), { withFileTypes: true }).flatMap(entry => entry.name === 'node_modules' || entry.name === 'dist' ? []
    : entry.isDirectory() ? files(join(directory, entry.name)) : SOURCE.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [join(directory, entry.name)] : []);
}
/** `scripts/` files the forecast workflows name directly, or start through a package.json script they call. */
function entryScripts(): string[] {
  const workflows = ['.github/workflows/forecast.yml', '.github/workflows/forecast-model.yml', '.github/actions/setup/action.yml'];
  const text = workflows.map(path => readFileSync(join(ROOT, path), 'utf8')).join('\n');
  const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const operations = readFileSync(join(ROOT, 'scripts/operations.ts'), 'utf8');
  const called = new Set([...text.matchAll(/\bpnpm (?:run )?([\w:-]+)/g), ...operations.matchAll(/\bpnpm\(\[\s*'([\w:-]+)'/g)].map(match => match[1]!));
  const commands = [text, ...[...called].flatMap(name => scripts[name] ?? [])].join('\n');
  return [...new Set([...commands.matchAll(/\bscripts\/[\w./-]+\.(?:[cm]?[jt]s)\b/g)].map(match => match[0]))];
}

it('lists exactly the scripts that forecast workflows run and import', () => {
  const closure = new Set<string>(), pending = entryScripts();
  expect(pending).toEqual(expect.arrayContaining(['scripts/operations.ts', 'scripts/forecast-dispatch.ts', 'scripts/workflow-models.ts', 'scripts/setup-pmtiles.mjs']));
  // Producer code outside scripts/ may import a script too (the terrain CLI imports operations.ts).
  const producerRoots = PRODUCER_SOURCE_PATHS.filter(path => path !== 'scripts' && existsSync(join(ROOT, path)) && !SOURCE.test(path) && !path.endsWith('.json') && !path.endsWith('.yaml'));
  for (const path of [...producerRoots, 'packages/client'].flatMap(files)) pending.push(...imports(path).filter(target => target.startsWith('scripts/')));
  while (pending.length) {
    const path = pending.pop()!;
    if (closure.has(path)) continue;
    expect(existsSync(join(ROOT, path)), path).toBe(true);
    closure.add(path);
    pending.push(...imports(path).filter(target => target.startsWith('scripts/')));
  }
  expect([...PUBLISHER_SCRIPTS].sort()).toEqual([...closure].sort());
});

it('lists exactly the client files the serving check reaches', () => {
  // Every client import in code a forecast workflow runs goes through the api entry; any other entry would run client code outside the list.
  const producerRoots = PRODUCER_SOURCE_PATHS.filter(path => path !== 'scripts' && existsSync(join(ROOT, path)) && !SOURCE.test(path) && !path.endsWith('.json') && !path.endsWith('.yaml'));
  const clientImports = [...PUBLISHER_SCRIPTS, ...producerRoots.flatMap(files)].flatMap(path =>
    [...readFileSync(join(ROOT, path), 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](@av\/client(?:\/[^'"]*)?)['"]/g)].map(match => `${path}: ${match[1]}`));
  expect(clientImports).toEqual(['scripts/smoke-api.ts: @av/client/api']);
  const { exports } = JSON.parse(readFileSync(join(ROOT, 'packages/client/package.json'), 'utf8')) as { exports: Record<string, string> };
  expect(exports['./api']).toBe('./src/client-api.ts');
  const closure = new Set<string>(), pending = ['packages/client/src/client-api.ts'];
  while (pending.length) {
    const path = pending.pop()!;
    if (closure.has(path)) continue;
    expect(existsSync(join(ROOT, path)), path).toBe(true);
    closure.add(path);
    pending.push(...imports(path));
    // A self-import by package name would reach files this relative walk misses.
    expect(readFileSync(join(ROOT, path), 'utf8'), path).not.toMatch(/['"]@av\/client(?:\/[^'"]*)?['"]/);
  }
  // Relative imports must stay inside packages/client; package imports are covered by the dependency check below.
  const local = [...closure].filter(path => path.startsWith('packages/client/'));
  expect(closure.size).toBe(local.length);
  expect([...SERVING_CLIENT_PATHS].sort()).toEqual(['packages/client/package.json', ...local].sort());
  for (const name of Object.keys(JSON.parse(readFileSync(join(ROOT, 'packages/client/package.json'), 'utf8')).dependencies as Record<string, string>)) {
    if (name.startsWith('@av/')) expect(PUBLICATION_PATHS, name).toContain(`packages/${name.slice(4)}`);
  }
});

it('ignores bench, smoke, test and Markdown changes but not producer, client or forecast workflow changes', () => {
  const relevant = ['apps/api/wrangler.json', '.npmrc', 'scripts/publication-workflow.ts', 'scripts/setup-pmtiles.mjs', 'apps/batch/src/render.ts', 'apps/batch/pmtiles.json',
    'packages/contracts/config/models.json', 'packages/client/src/client-api.ts', 'package.json', 'pnpm-lock.yaml',
    '.github/workflows/forecast.yml', '.github/workflows/forecast-model.yml', '.github/actions/setup/action.yml'];
  const ignored = ['scripts/preview-scrub.ts', 'scripts/wind-feature-smoke.ts', 'scripts/publication-workflow.test.ts', 'apps/batch/src/render.test.ts',
    'apps/batch/src/split-grib/README.md', 'packages/client/src/client-view.ts', 'packages/client/src/client-route.ts', 'packages/client/src/index.ts', '.github/workflows/ci.yml', '.github/workflows/deploy.yml', 'docs/science.md'];
  for (const path of [...relevant, ...ignored]) expect(existsSync(join(ROOT, path)), path).toBe(true);
  // The same pathspecs assertPublishableRevision hands to `git diff`, evaluated against the tracked tree.
  const selected = new Set(execFileSync('git', ['ls-files', '--', ...PUBLICATION_PATHS], { cwd: ROOT, encoding: 'utf8' }).split('\n'));
  expect(relevant.filter(path => !selected.has(path))).toEqual([]);
  expect(ignored.filter(path => selected.has(path))).toEqual([]);
  expect(FORECAST_WORKFLOW_PATHS.every(path => existsSync(join(ROOT, path)))).toBe(true);
});
