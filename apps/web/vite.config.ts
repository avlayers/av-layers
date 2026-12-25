import { fileURLToPath } from 'node:url';
import { preact } from '@preact/preset-vite';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { browserBundleBudget } from '../../scripts/browser-bundle.js';

/** The oldest browsers it runs on: those of v1. */
const FLOOR = ['safari17.4', 'chrome116', 'firefox124'];
/** What the first look needs besides the entry: the forecast, the reader of map tiles, the time zones. */
const FIRST = /\/packages\/(?:feed\/src\/live\/(?:index|late)|client\/src\/client-timezone)\.ts$/;
/** The map library comes after it (src/shell/firstlook.ts). */
const LAND = /\/packages\/map\/src\/maplibre\.ts$/;
const MAP_WORKER = /\/maplibre-gl-worker-[\w-]+\.js$/;
/** The files both apps ship lie with v1 until the swap (docs/swap.md); a build of v2 leaves them out. */
const SHARED_FILES = fileURLToPath(new URL('../preview/public', import.meta.url));
/** Hosts of the first look: heights under the launches, then the land. */
const HOSTS = ['https://tiles.mapterhorn.com', 'https://tiles.openfreemap.org'];

const linkTo = (attrs: Readonly<Record<string, string | boolean>>) => ({
  tag: 'link',
  attrs: { crossorigin: true, ...attrs },
  injectTo: 'head' as const
});
/** The page names what the first look needs, so the browser fetches it while the entry is on its way. */
function fetchEarly(api: string | undefined): Plugin {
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
          if (item.moduleIds.some(id => FIRST.test(id.replaceAll('\\', '/')))) visit(file);
        const hosts = [...(api ? [new URL(api).origin] : []), ...HOSTS];
        return [
          ...hosts.map(href => linkTo({ rel: 'preconnect', href })),
          ...[...early].map(file => linkTo({ rel: 'modulepreload', href: `/${file}` }))
        ];
      }
    }
  };
}

export default defineConfig(({ command, mode }) => ({
  plugins: [
    preact(),
    fetchEarly(loadEnv(mode, process.cwd(), 'AV_API_BASE')['AV_API_BASE']),
    /* a few percent over what there is, so a fix fits and a new library does not */
    browserBundleBudget({
      entry: 84_000,
      firstForecast: 500_000,
      lazy: 154_000,
      firstForecastModules: new RegExp(`${FIRST.source}|${LAND.source}`),
      worker: { file: MAP_WORKER, limit: 152_000 },
      css: { entry: 11_500, firstForecast: 11_500, lazy: 500 }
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
