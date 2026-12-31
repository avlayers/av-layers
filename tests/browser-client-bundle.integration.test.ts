import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { expect, it } from 'vitest';
import { browserBundleBudget } from '../scripts/browser-bundle.js';

it('bundles the validated ApiClient without forecast or server modules', async () => {
  const entry = 'api-client-entry', resolved = '\0' + entry;
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [browserBundleBudget({ entry: 100_000, firstForecast: 100_000, lazy: 0 }), {
      name: entry,
      resolveId(id) { if (id === entry) return resolved; },
      load(id) {
        if (id === resolved) return "export { ApiClient, routePackReads, routePackValues, routeSampleValues } from '@av/client';";
      }
    }],
    build: {
      write: false,
      target: 'es2022',
      minify: 'esbuild',
      rollupOptions: { input: entry, preserveEntrySignatures: 'strict', output: { format: 'es' } }
    }
  });
  if (Array.isArray(built) || !('output' in built)) throw new Error('Expected an in-memory bundle');
  const chunks = built.output.filter(output => output.type === 'chunk');
  expect(chunks).toHaveLength(1);
  const chunk = chunks[0];
  expect(chunk.exports).toEqual(['ApiClient', 'routePackReads', 'routePackValues', 'routeSampleValues']);
  const emitted = Object.entries(chunk.modules).filter(([, module]) => module.renderedLength > 0).map(([id]) => id);
  expect(emitted.some(id => id.includes('/node_modules/zod/'))).toBe(true);
  expect(emitted.some(id => id.endsWith('/contracts/src/publication.ts'))).toBe(true);
  expect(emitted.some(id => id.endsWith('/contracts/src/point-products.ts'))).toBe(true);
  expect(emitted.some(id => /\/packages\/(forecast|records)\//.test(id))).toBe(false);
});

it('rejects CSS over its gzip budget', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'css-budget-'));
  try {
    await writeFile(join(dir, 'entry.css'), '.a { color: red; }');
    await writeFile(join(dir, 'entry.js'), "import './entry.css';");
    const bundle = (entry: number) => build({
      configFile: false,
      logLevel: 'silent',
      root: dir,
      plugins: [browserBundleBudget({ entry: 100_000, firstForecast: 100_000, lazy: 0, css: { entry, firstForecast: 100_000, lazy: 0 } })],
      build: { write: false, rollupOptions: { input: join(dir, 'entry.js') } }
    });
    await expect(bundle(1)).rejects.toThrow(/Browser CSS budget exceeded: entry \d+\/1/);
    await expect(bundle(1_000)).resolves.toBeDefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('rejects a worker asset over its gzip budget, or none emitted', async () => {
  const entry = 'worker-entry', resolved = '\0' + entry;
  const bundle = (limit: number, emit = true) => build({
    configFile: false,
    logLevel: 'silent',
    plugins: [browserBundleBudget({ entry: 100_000, firstForecast: 100_000, lazy: 0, worker: { file: /\/map-worker-\w+\.js$/, limit } }), {
      name: entry,
      resolveId(id) { if (id === entry) return resolved; },
      load(id) { if (id === resolved) return 'export const ready = true;'; },
      buildStart() { if (emit) this.emitFile({ type: 'asset', fileName: 'assets/map-worker-abc.js', source: 'self.onmessage = () => {};'.repeat(20) }); }
    }],
    build: { write: false, rollupOptions: { input: entry, preserveEntrySignatures: 'strict', output: { format: 'es' } } }
  });
  await expect(bundle(10)).rejects.toThrow(/Browser worker budget exceeded or worker missing: \d+\/10/);
  await expect(bundle(10_000, false)).rejects.toThrow('0/10000');
  await expect(bundle(10_000)).resolves.toBeDefined();
});
