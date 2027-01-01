// package.json scripts stay short commands and size caps live only in budgets.ts (docs/development.md#tests-and-builds).
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifests = ['package.json', ...['apps', 'packages'].flatMap(group =>
  readdirSync(new URL(`../${group}/`, import.meta.url)).map(name => `${group}/${name}/package.json`))];
const scripts = (path: string): Record<string, string> => (JSON.parse(read(path)) as { scripts?: Record<string, string> }).scripts ?? {};

it('keeps inline code and numeric limits out of every package.json', () => {
  const offending = manifests.flatMap(path => Object.entries(scripts(path))
    .filter(([, command]) => /\b(?:node|tsx)\b[^&|;]*\s(?:-[ep]{1,2}|--eval|--print|--input-type)\b|\b(?:ba)?sh -c\b|\bpython3? -c\b|\d{5,}/.test(command.replaceAll('_', '')))
    .map(([name]) => `${path} ${name}`));
  expect(offending).toEqual([]);
});

it('names only existing scripts in each `pnpm run /regex/` group', () => {
  const root = scripts('package.json');
  const groups = Object.values(root).flatMap(command => [...command.matchAll(/["']\/[^"']*["']/g)].map(([arg]) => arg));
  // Only the `"/^(a|b)$/"` form: pnpm runs whatever a looser regex matches and skips a part that matches nothing.
  expect(groups.filter(arg => !/^"\/\^\(.+\)\$\/"$/.test(arg))).toEqual([]);
  const unmatched = groups.flatMap(arg => arg.slice(4, -4).split('|'))
    .filter(part => !Object.keys(root).some(name => new RegExp(`^(?:${part})$`).test(name)));
  expect(unmatched).toEqual([]);
});

it('takes every browser cap from budgets.ts', () => {
  for (const app of ['preview', 'web']) {
    const config = read(`apps/${app}/vite.config.ts`);
    expect(config).not.toMatch(/browserBundleBudget|swBudget\(\d/);
    expect(config).toMatch(/bundleBudget\('(?:map|web)'/);
  }
});
