import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseAst } from 'vite';
import { afterEach, expect, it } from 'vitest';
import { browserBundleBudget, bundleOverrun, compactGlsl, compactShaders } from './browser-bundle.ts';

const chunk = (fileName: string, imports: string[] = [], dynamicImports: string[] = [], facadeModuleId: string | null = `/src/${fileName}`, moduleIds: string[] = []) => ({
  fileName, type: 'chunk', code: `export default "${fileName}"`, imports, dynamicImports,
  facadeModuleId, modules: {}, moduleIds,
  isEntry: fileName === 'app', isDynamicEntry: fileName === 'field' || fileName === 'suggest'
});
const bytes = (name: string) => gzipSync(chunk(name).code).byteLength;
const both = bytes('field') + bytes('suggest');

const fixture = {
  mode: 'fixture', build: { minify: 'esbuild' },
  env: { AV_API_BASE: 'http://127.0.0.1:8080', VITE_BUILD_REVISION: 'smoke' }
};

it('drops shader comments and indentation, and keeps directives on their own lines', () => {
  expect(compactGlsl('/* licence */\n#define A 1 // one\n\n  float f() {\n    return a / b;\n  }\n')).toBe('\n#define A 1\nfloat f() {\nreturn a / b;\n}\n');
});

it('compacts embedded GLSL without editing other strings or moving directives', () => {
  const { transform } = compactShaders();
  if (typeof transform !== 'function') throw new Error('Missing shader transform');
  const run = (code: string, file: string) => transform.call({ parse: parseAst } as unknown as ThisParameterType<typeof transform>, code, file);
  const literal = 'const a="float x;\\n\\t#define X 2", b="name\\n\\tvalue"';
  expect(run(literal, '/node_modules/three/build/three.module.js')).toMatchObject({ code: literal.replace('\\t#define', '#define') });
  const template = 'const a=`float x; // x\n   #define X 2\n`';
  expect(run(template, '/packages/route3d/src/wind-field.ts')).toMatchObject({ code: 'const a=`float x;\n#define X 2\n`' });
  expect(run(template, '/other.ts')).toBeNull();
});

afterEach(() => {
  delete process.env.AV_BUNDLE_WARN;
  delete process.env.GITHUB_STEP_SUMMARY;
});

function measure(roots: string[], limit = both, lazy = bytes('shared'), config?: typeof fixture, warnings: string[] = [], field = chunk('field', ['shared']), holds?: RegExp[]) {
  const app = chunk('app', [], roots);
  const bundle = { app, suggest: chunk('suggest', ['shared']), field, shared: chunk('shared') };
  const plugin = browserBundleBudget({
    entry: bytes('app'), firstForecast: bytes('app'), lazy,
    features: [{ entries: [/field$/, /suggest$/, /src\/suggest$/], label: 'XC', limit, holds }]
  });
  const { configResolved, generateBundle: hook } = plugin;
  if (config && typeof configResolved === 'function')
    configResolved.call({} as ThisParameterType<typeof configResolved>, config as unknown as Parameters<typeof configResolved>[0]);
  if (typeof hook !== 'function') throw new Error('Missing budget hook');
  hook.call({
    error(message: string) { throw new Error(message); },
    warn(message: string) { warnings.push(message); }
  } as unknown as ThisParameterType<typeof hook>,
  {} as Parameters<typeof hook>[0], bundle as unknown as Parameters<typeof hook>[1], false);
}

it.each(['field', 'suggest'])('rejects a missing reachable %s entry even when its sibling fits', missing => {
  expect(() => measure(['field', 'suggest'].filter(name => name !== missing))).toThrow(new RegExp(`XC missing dynamic entry .*${missing}`));
});

it('finds a feature entry the bundler merged with a small chunk', () => {
  const merged = chunk('field', ['shared'], [], null, ['/src/small', '/src/field']);
  measure(['field', 'suggest'], both, bytes('shared'), undefined, [], merged);
  expect(() => measure(['field', 'suggest'], both - 1, bytes('shared'), undefined, [], merged)).toThrow('XC missing or over budget');
});

it('fails a feature whose own chunks lose a module it must hold', () => {
  const field = chunk('field', ['shared'], [], '/src/field', ['/src/field', '/src/engine']);
  measure(['field', 'suggest'], both, bytes('shared'), undefined, [], field, [/src\/engine$/]);
  expect(() => measure(['field', 'suggest'], both, bytes('shared'), undefined, [], chunk('field', ['shared']), [/src\/engine$/])).toThrow('XC chunks miss');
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

it('warns in the summary on a 10 B overrun when AV_BUNDLE_WARN is set, and fails without it', () => {
  const roots = ['field', 'suggest'];
  expect(() => measure(roots, both - 10)).toThrow('XC missing or over budget');
  expect(() => measure(roots, both, bytes('shared') - 10)).toThrow('Browser JS budget exceeded');

  const dir = mkdtempSync(join(tmpdir(), 'bundle-warn-'));
  const summary = join(dir, 'summary.md');
  try {
    process.env.AV_BUNDLE_WARN = '1';
    process.env.GITHUB_STEP_SUMMARY = summary;
    const warnings: string[] = [];
    measure(roots, both - 10, bytes('shared') - 10, undefined, warnings);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('Browser JS budget exceeded');
    expect(warnings[1]).toContain('XC missing or over budget');
    const written = readFileSync(summary, 'utf8');
    expect(written).toContain('Browser JS budget exceeded');
    expect(written).toContain('XC missing or over budget');

    const swWarnings: string[] = [];
    bundleOverrun({ error(message: string) { throw new Error(message); }, warn(message: string) { swWarnings.push(message); } }, 'Service worker budget exceeded: 100/90 B gzip');
    expect(swWarnings).toEqual(['Service worker budget exceeded: 100/90 B gzip']);
    expect(readFileSync(summary, 'utf8')).toContain('Service worker budget exceeded: 100/90 B gzip');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('keeps structural checks as hard errors even when AV_BUNDLE_WARN is set', () => {
  process.env.AV_BUNDLE_WARN = '1';
  expect(() => measure(['field'])).toThrow('XC missing dynamic entry');

  const run = (bundle: Record<string, unknown>, limits: Parameters<typeof browserBundleBudget>[0]) => {
    const hook = browserBundleBudget(limits).generateBundle;
    if (typeof hook !== 'function') throw new Error('Missing budget hook');
    hook.call({ error(message: string) { throw new Error(message); }, warn() {} } as unknown as ThisParameterType<typeof hook>,
      {} as Parameters<typeof hook>[0], bundle as Parameters<typeof hook>[1], false);
  };

  // MapLibre in entry
  const mapEntry = { ...chunk('app'), modules: { '/node_modules/maplibre-gl/dist/maplibre-gl.js': { renderedLength: 10 } } };
  expect(() => run({ app: mapEntry }, { entry: 1000, firstForecast: 1000, lazy: 0 })).toThrow('Entry chunk app includes');

  // MapLibre chunk that an app change would rename
  const library = '/node_modules/.pnpm/maplibre-gl@6/node_modules/maplibre-gl/dist/maplibre-gl.mjs';
  const map = (imports: string[], moduleIds: string[], dynamicImports: string[] = []) => ({ app: chunk('app', [], ['map']), map: chunk('map', imports, dynamicImports, library, moduleIds), shared: chunk('shared') });
  const limits = { entry: 1000, firstForecast: 1000, lazy: 1000 };
  expect(() => run(map([], [library]), limits)).not.toThrow();
  expect(() => run(map(['shared'], [library]), limits)).toThrow('MapLibre chunk map must hold only MapLibre');
  expect(() => run(map([], [library], ['shared']), limits)).toThrow('MapLibre chunk map must hold only MapLibre');
  expect(() => run(map([], [library, '/src/map/land.ts']), limits)).toThrow('MapLibre chunk map must hold only MapLibre');

  // Server module in browser
  const serverEntry = { ...chunk('app'), modules: { '/apps/api/src/index.ts': { renderedLength: 10 } } };
  expect(() => run({ app: serverEntry }, { entry: 1000, firstForecast: 1000, lazy: 0 })).toThrow('emits server module');

  // Missing lazy chunk
  expect(() => run({ app: chunk('app') }, { entry: 1000, firstForecast: 1000, lazy: 100 })).toThrow('Browser JS budget exceeded or lazy chunk missing');

  // Missing worker
  expect(() => run({ app: chunk('app') }, { entry: 1000, firstForecast: 1000, lazy: 0, worker: { file: /worker\.js$/, limit: 100 } })).toThrow('Browser worker budget exceeded or worker missing: 0/100');
});
