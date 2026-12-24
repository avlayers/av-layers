import { fileURLToPath } from 'node:url';
import { preact } from '@preact/preset-vite';
import { defineConfig, type Plugin } from 'vite';
import { browserBundleBudget } from '../../scripts/browser-bundle.js';

/** The browser floor in README.md. */
const FLOOR = ['safari17.4', 'chrome116', 'firefox124'];
/** What comes right after the first draw: the forecast, the reader of map tiles, the time zones, the map library. */
const SECOND = /\/packages\/(?:feed\/src\/live\/(?:index|late)|client\/src\/client-timezone|map\/src\/maplibre)\.ts$/;
const MAP_WORKER = /\/maplibre-gl-worker-[\w-]+\.js$/;
/** The files both apps ship lie with v1 until the swap (docs/swap.md); a build of v2 leaves them out. */
const SHARED_FILES = fileURLToPath(new URL('../preview/public', import.meta.url));

/** The page names those parts, so the browser fetches them while the forecast is on its way. */
function fetchEarly(): Plugin {
  return {
    name: 'fetch-early',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle, chunk }) {
        const chunks = new Map(
          Object.values(bundle ?? {}).flatMap(item => (item.type === 'chunk' ? [[item.fileName, item] as const] : []))
        );
        const early = new Set<string>();
        const visit = (file: string): void => {
          if (early.has(file) || chunk?.imports.includes(file) || file === chunk?.fileName) return;
          early.add(file);
          chunks.get(file)?.imports.forEach(visit);
        };
        for (const [file, item] of chunks)
          if (item.moduleIds.some(id => SECOND.test(id.replaceAll('\\', '/')))) visit(file);
        const worker = Object.keys(bundle ?? {}).find(file => MAP_WORKER.test(`/${file}`));
        return [
          {
            tag: 'link',
            attrs: { rel: 'preconnect', href: 'https://tiles.openfreemap.org', crossorigin: true },
            injectTo: 'head' as const
          },
          ...[...early].map(file => ({
            tag: 'link',
            attrs: { rel: 'modulepreload', crossorigin: true, href: `/${file}` },
            injectTo: 'head' as const
          })),
          ...(worker
            ? [{ tag: 'link', attrs: { rel: 'prefetch', href: `/${worker}` }, injectTo: 'head' as const }]
            : [])
        ];
      }
    }
  };
}

export default defineConfig(({ command }) => ({
  plugins: [
    preact(),
    fetchEarly(),
    browserBundleBudget({
      entry: 85_000,
      firstForecast: 488_000,
      lazy: 135_000,
      firstForecastModules: SECOND,
      worker: { file: MAP_WORKER, limit: 152_000 },
      css: { entry: 11_000, firstForecast: 11_000, lazy: 500 }
    })
  ],
  envPrefix: ['VITE_', 'AV_API_BASE'],
  publicDir: command === 'serve' ? SHARED_FILES : false,
  server: { port: 5190, strictPort: false },
  build: {
    modulePreload: { polyfill: false },
    minify: 'terser',
    terserOptions: { ecma: 2020, safari10: false, compress: { passes: 3, inline: 1 } },
    target: FLOOR,
    cssTarget: FLOOR,
    sourcemap: true,
    rollupOptions: {
      output: {
        chunkFileNames: 'assets/w-[hash].js',
        entryFileNames: 'assets/w-[hash].js',
        hoistTransitiveImports: false
      }
    }
  }
}));
