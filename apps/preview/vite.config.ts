import preact from '@preact/preset-vite';
import { browserBundleBudget } from '../../scripts/browser-bundle.js';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/** Preconnect to the API origin the app reads from `AV_API_BASE`; local origins need none. */
function apiPreconnect(base: string | undefined) {
  const origin = base ? new URL(base).origin : null;
  return {
    name: 'api-preconnect',
    transformIndexHtml: () => origin && !['localhost', '127.0.0.1'].includes(new URL(origin).hostname)
      ? [{ tag: 'link', attrs: { rel: 'preconnect', href: origin, crossorigin: true }, injectTo: 'head' as const }] : []
  };
}

/**
 * The entry imports the map and app chunks dynamically, so the browser would only find them once
 * the entry has run. Preload them, and everything they import, from the HTML, and prefetch the
 * MapLibre worker into the HTTP cache: all download while discovery waits on the API.
 */
function preloadFirstForecast(): Plugin {
  let base = '/';
  return {
    name: 'preload-first-forecast',
    apply: 'build',
    configResolved(config) { base = config.base; },
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle, chunk }) {
        if (!bundle || chunk?.facadeModuleId !== fileURLToPath(new URL('index.html', import.meta.url))) return [];
        const chunks = new Map(Object.values(bundle).flatMap(item => item.type === 'chunk' ? [[item.fileName, item] as const] : []));
        const loaded = new Set<string>(), visit = (file: string) => {
          if (loaded.has(file)) return;
          loaded.add(file);
          for (const next of chunks.get(file)?.imports ?? []) visit(next);
        };
        visit(chunk.fileName);
        const eager = new Set(loaded), preload = new Set<string>();
        for (const file of chunk.dynamicImports) visit(file);
        for (const file of loaded) if (!eager.has(file)) preload.add(file);
        const worker = Object.keys(bundle).find(file => /\/maplibre-gl-worker-[\w-]+\.js$/.test(file));
        const styles = new Set([...preload].flatMap(file => [...chunks.get(file)?.viteMetadata?.importedCss ?? []]));
        return [
          ...[...preload].map(file => ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: `${base}${file}` }, injectTo: 'head' as const })),
          ...[...styles].map(file => ({ tag: 'link', attrs: { rel: 'preload', as: 'style', crossorigin: true, href: `${base}${file}` }, injectTo: 'head' as const })),
          ...(worker ? [{ tag: 'link', attrs: { rel: 'prefetch', href: `${base}${worker}` }, injectTo: 'head' as const }] : [])
        ];
      }
    }
  };
}

export default defineConfig(({ mode }) => ({
  envPrefix: ['VITE_', 'AV_API_BASE'],
  // First-forecast budget includes MapLibre GL plus the pinned @deck.gl/* and @luma.gl/* wind renderer.
  plugins: [preact(), preloadFirstForecast(), apiPreconnect(process.env.AV_API_BASE ?? loadEnv(mode, process.cwd(), 'AV_API_BASE').AV_API_BASE), browserBundleBudget({ entry: 85_000, firstForecast: 736_000, lazy: 120_000, firstForecastModules: /\/src\/(?:app\.tsx|app\/create-preview-app\.ts)$/, auxiliaryEntries: /\/windgram-fixtures\.html$/, css: { entry: 10_380, firstForecast: 23_440, lazy: 2_390 } }), {
    name: 'emit-notices',
    apply: 'build',
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'MapLibre-LICENSE.txt', source: await readFile(join(require.resolve('maplibre-gl/package.json'), '..', 'LICENSE.txt')) });
      this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY_NOTICES.txt', source: await readFile(new URL('../../THIRD_PARTY_NOTICES.txt', import.meta.url)) });
    }
  }],
  build: {
    minify: 'terser',
    target: 'es2022',
    sourcemap: true,
    outDir: 'dist',
    rollupOptions: { input: ['index.html', 'windgram-fixtures.html'].map(page => fileURLToPath(new URL(page, import.meta.url))) }
  }
}));
