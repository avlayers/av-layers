import { fileURLToPath } from 'node:url';
import { preact } from '@preact/preset-vite';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { browserBundleBudget } from '../../scripts/browser-bundle.js';

/** The oldest supported browsers, the same as for v1. src/main.ts checks for them. */
const BROWSER_FLOOR = ['safari17.4', 'chrome116', 'firefox124'];
/** Modules that load right after the entry: the forecast, map tiles and time zones. */
const FIRST_LOOK = [
  'packages/feed/src/live/index.ts',
  'packages/feed/src/live/tilereaders.ts',
  'packages/client/src/client-timezone.ts'
];
/** The map library loads after them (src/shell/firstlook.ts). */
const LAND = 'packages/map/src/maplibre.ts';
const MAP_WORKER = /\/maplibre-gl-worker-[\w-]+\.js$/;
/** Files that both apps share. They are in v1 until the swap (docs/swap.md), so a build of v2 leaves them out. */
const SHARED_FILES = fileURLToPath(new URL('../preview/public', import.meta.url));
/** Hosts of height tiles and of the map. */
const HOSTS = ['https://tiles.mapterhorn.com', 'https://tiles.openfreemap.org'];

const linkTo = (attrs: Readonly<Record<string, string | boolean>>) => ({
  tag: 'link',
  attrs: { crossorigin: true, ...attrs },
  injectTo: 'head' as const
});
/** Preloads the modules of the first look, so the browser requests them together with the entry. */
function preloadFirstLook(api: string | undefined): Plugin {
  return {
    name: 'preload-first-look',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle, chunk: entry }) {
        const chunks = Object.values(bundle ?? {}).filter(item => item.type === 'chunk');
        const files = new Set<string>();
        const add = (file: string): void => {
          if (files.has(file) || entry?.imports.includes(file) || file === entry?.fileName) return;
          files.add(file);
          chunks.find(({ fileName }) => fileName === file)?.imports.forEach(add);
        };
        for (const module of FIRST_LOOK) {
          const chunk = chunks.find(({ moduleIds }) => moduleIds.some(id => id.replaceAll('\\', '/').endsWith(module)));
          if (!chunk) throw new Error(`No chunk contains ${module}`);
          add(chunk.fileName);
        }
        const hosts = [...(api ? [new URL(api).origin] : []), ...HOSTS];
        return [
          ...hosts.map(href => linkTo({ rel: 'preconnect', href })),
          ...[...files].map(file => linkTo({ rel: 'modulepreload', href: `/${file}` }))
        ];
      }
    }
  };
}

export default defineConfig(({ command, mode }) => ({
  plugins: [
    preact(),
    preloadFirstLook(loadEnv(mode, process.cwd(), 'AV_API_BASE')['AV_API_BASE']),
    /* a few percent above the current size: enough for a fix, too little for another library */
    browserBundleBudget({
      entry: 84_000,
      firstForecast: 500_000,
      lazy: 154_000,
      firstForecastModules: new RegExp(`/(?:${[...FIRST_LOOK, LAND].join('|').replaceAll('.', '\\.')})$`),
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
    target: BROWSER_FLOOR,
    cssTarget: BROWSER_FLOOR,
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
