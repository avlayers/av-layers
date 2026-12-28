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

function measure(roots: string[], limit = both, lazy = bytes('shared')) {
  const app = chunk('app', [], roots);
  const bundle = { app, suggest: chunk('suggest', ['shared']), field: chunk('field', ['shared']), shared: chunk('shared') };
  const hook = browserBundleBudget({
    entry: bytes('app'), firstForecast: bytes('app'), lazy,
    features: [{ entries: [/field$/, /suggest$/, /src\/suggest$/], label: 'XC', limit }]
  }).generateBundle;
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
