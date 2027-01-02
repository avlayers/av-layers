import { fileURLToPath } from 'node:url';
import { preact } from '@preact/preset-vite';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { webAnalytics } from '../../scripts/analytics.js';
import { bundleBudget, chunkNames, compactShaders, MAPLIBRE } from '../../scripts/browser-bundle.js';
import { fixedMetrics } from '../../scripts/fixed-metrics.js';
import { bundledNotices } from '../../scripts/licenses.js';
import { localTiles } from '../../scripts/local-tiles.js';

// Reuse common letters across chunks for better gzip compression without moving lazy screens into startup.
// Terser skips reserved names and names already in scope.
function shortName(n: number): string {
  const letters = 'etnarsoilcdumfhp';
  let name = '';
  do {
    name += letters.charAt(n % letters.length);
    n = Math.floor(n / letters.length) - 1;
  } while (n >= 0);
  return name;
}

/** The oldest supported browsers, the same as for v1. src/main.ts checks for them. */
const BROWSER_FLOOR = ['safari17.4', 'chrome116', 'firefox124'];
/** Modules that load right after the entry: forecast, weather overlays, map tiles and time zones. */
const FIRST_LOOK = [
  'apps/web/src/map/weather.ts',
  'packages/feed/src/live/index.ts',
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
/**
 * Preloads what the first look needs, so the browser requests it together with the entry: the modules and the list of forecast models. The
 * links to the map library do nothing until src/shell/firstlook.ts activates them.
 */
function preloadFirstLook(api: string | undefined): Plugin {
  return {
    name: 'preload-first-look',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle, chunk: entry }) {
        const chunks = Object.values(bundle ?? {}).filter(item => item.type === 'chunk');
        const files = new Set([entry?.fileName, ...(entry?.imports ?? [])]);
        /** The files of a module that the page does not load yet. */
        const filesOf = (module: string): readonly string[] => {
          const chunk = chunks.find(({ moduleIds }) => moduleIds.some(id => id.replaceAll('\\', '/').endsWith(module)));
          if (!chunk) throw new Error(`No chunk contains ${module}`);
          const own: string[] = [];
          const add = (file: string): void => {
            if (files.has(file)) return;
            files.add(file);
            own.push(file);
            chunks.find(({ fileName }) => fileName === file)?.imports.forEach(add);
          };
          add(chunk.fileName);
          return own;
        };
        const linksTo = (modules: readonly string[], attrs: Readonly<Record<string, string>>) =>
          modules.flatMap(filesOf).map(file => linkTo({ ...attrs, href: `/${file}` }));
        const hosts = [...(api ? [new URL(api).origin] : []), ...HOSTS];
        return [
          ...hosts.map(href => linkTo({ rel: 'preconnect', href })),
          ...(api ? [linkTo({ rel: 'preload', as: 'fetch', href: `${api}/v1/catalog` })] : []),
          ...linksTo(FIRST_LOOK, { rel: 'modulepreload' }),
          ...linksTo([LAND], { rel: 'later', fetchpriority: 'low' })
        ];
      }
    }
  };
}

export default defineConfig(({ command, mode }) => ({
  plugins: [
    compactShaders(),
    preact(),
    fixedMetrics(fileURLToPath(new URL('../../packages/tokens/tokens.css', import.meta.url))),
    preloadFirstLook(loadEnv(mode, process.cwd(), 'AV_API_BASE')['AV_API_BASE']),
    webAnalytics(),
    localTiles(process.cwd(), mode),
    bundleBudget('web', {
      features: {
        'XC reach': [
          /\/packages\/feed\/src\/live\/xc\/index\.ts$/,
          /\/apps\/web\/src\/map\/xc\.ts$/,
          /\/apps\/web\/src\/route\/XcFinder\.tsx$/
        ],
        // Relief is the view's own chunk and imports its CSS.
        '3D view': [/\/packages\/route3d\/src\/index\.ts$/, /\/apps\/web\/src\/relief\/Relief\.tsx$/],
        // The engine of @av/packs, which v1 shares: in its own chunk, so a page without areas never runs it.
        'Offline areas': [/\/packages\/feed\/src\/live\/areas\/index\.ts$/, /\/apps\/web\/src\/shell\/offline\.ts$/]
      },
      holds: { 'Offline areas': [/\/packages\/packs\/src\/session\.ts$/] },
      firstForecastModules: new RegExp(`/(?:${[...FIRST_LOOK, LAND].join('|').replaceAll('.', '\\.')})$`),
      mapWorker: MAP_WORKER
    }),
    bundledNotices({ fileName: 'v2/THIRD_PARTY_NOTICES.txt' })
  ],
  envPrefix: ['VITE_', 'AV_API_BASE'],
  publicDir: command === 'serve' ? SHARED_FILES : false,
  server: { port: 5190, strictPort: false },
  build: {
    modulePreload: { polyfill: false },
    minify: 'terser',
    terserOptions: {
      ecma: 2020,
      safari10: false,
      compress: { passes: 2, inline: 1 },
      mangle: { nth_identifier: { get: shortName } }
    },
    target: BROWSER_FLOOR,
    cssTarget: BROWSER_FLOOR,
    sourcemap: 'hidden',
    rollupOptions: {
      output: {
        chunkFileNames: chunkNames('w'),
        entryFileNames: 'assets/w-[hash].js',
        // Combine tiny shared chunks while keeping XC overlays separate.
        experimentalMinChunkSize: 1250,
        hoistTransitiveImports: false,
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          const path = id.replaceAll('\\', '/');
          if (MAPLIBRE.test(path)) return 'maplibre';
          // Load the day and week rows together, and the layer picker with its thumbnails.
          if (path.includes('/apps/web/src/board/')) return 'board';
          if (
            /\/apps\/web\/src\/layers\/(thumbs\/|here\.|Layers\.|Models\.|picker\.|opacity\.|WindStyles\.)/.test(path)
          )
            return 'layers';
          return undefined;
        }
      }
    }
  }
}));
