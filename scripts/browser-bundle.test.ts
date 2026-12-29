import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { browserBundleBudget } from './browser-bundle.ts';

const chunk = (fileName: string, imports: string[] = [], dynamicImports: string[] = []) => ({
  fileName, type: 'chunk', code: `export default "${fileName}"`, imports, dynamicImports,
  facadeModuleId: `/src/${fileName}`, modules: {}, moduleIds: [],
  isEntry: fileName === 'app', isDynamicEntry: fileName === 'field' || fileName === 'suggest'
});
const bytes = (name: string) => gzipSync(chunk(name).code).byteLength;
const both = bytes('field') + bytes('suggest');

const fixture = {
  mode: 'fixture', build: { minify: 'esbuild' },
  env: { AV_API_BASE: 'http://127.0.0.1:8080', VITE_BUILD_REVISION: 'smoke' }
};

function measure(roots: string[], limit = both, lazy = bytes('shared'), config?: typeof fixture) {
  const app = chunk('app', [], roots);
  const bundle = { app, suggest: chunk('suggest', ['shared']), field: chunk('field', ['shared']), shared: chunk('shared') };
  const plugin = browserBundleBudget({
    entry: bytes('app'), firstForecast: bytes('app'), lazy,
    features: [{ entries: [/field$/, /suggest$/, /src\/suggest$/], label: 'XC', limit }]
  });
  const { configResolved, generateBundle: hook } = plugin;
  if (config && typeof configResolved === 'function')
    configResolved.call({} as ThisParameterType<typeof configResolved>, config as unknown as Parameters<typeof configResolved>[0]);
  if (typeof hook !== 'function') throw new Error('Missing budget hook');
  hook.call({ error(message: string) { throw new Error(message); } } as ThisParameterType<typeof hook>,
    {} as Parameters<typeof hook>[0], bundle as unknown as Parameters<typeof hook>[1], false);
}

it.each(['field', 'suggest'])('rejects a missing reachable %s entry even when its sibling fits', missing => {
  expect(() => measure(['field', 'suggest'].filter(name => name !== missing))).toThrow(new RegExp(`XC missing dynamic entry .*${missing}`));
});

it('charges both roots once and keeps shared imports in the lazy total', () => {
  const roots = ['field', 'suggest'];
  measure(roots);
  expect(() => measure(roots, both - 1)).toThrow('XC missing or over budget');
  expect(() => measure(roots, both, bytes('shared') - 1)).toThrow('Browser JS budget exceeded');
});

it('only skips byte counts for a disposable loopback build and still checks its imports', () => {
  const overBudget = (config: typeof fixture) => measure(['field', 'suggest'], both - 1, bytes('shared'), config);
  overBudget(fixture);
  expect(() => measure(['field'], both, bytes('shared'), fixture)).toThrow('XC missing dynamic entry');
  expect(() => overBudget({ ...fixture, mode: 'production' })).toThrow('XC missing or over budget');
  expect(() => overBudget({ ...fixture, build: { minify: 'terser' } })).toThrow('XC missing or over budget');
  expect(() => overBudget({ ...fixture, env: { ...fixture.env, AV_API_BASE: 'https://api.example.org' } })).toThrow('XC missing or over budget');
  expect(() => overBudget({ ...fixture, env: { ...fixture.env, VITE_BUILD_REVISION: 'release' } })).toThrow('XC missing or over budget');
});
