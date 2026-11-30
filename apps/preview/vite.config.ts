import preact from '@preact/preset-vite';
import { browserBundleBudget } from '../../scripts/browser-bundle.js';
import { defineConfig, loadEnv } from 'vite';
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

export default defineConfig(({ mode }) => ({
  envPrefix: ['VITE_', 'AV_API_BASE'],
  // First-forecast budget includes MapLibre GL plus the pinned @deck.gl/* and @luma.gl/* wind renderer.
  plugins: [preact(), apiPreconnect(process.env.AV_API_BASE ?? loadEnv(mode, process.cwd(), 'AV_API_BASE').AV_API_BASE), browserBundleBudget({ entry: 85_000, firstForecast: 735_000, lazy: 120_000, firstForecastModules: /\/src\/(?:app\.tsx|app\/create-preview-app\.ts)$/, auxiliaryEntries: /\/windgram-fixtures\.html$/ }), {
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
