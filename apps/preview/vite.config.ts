import { decodeIndex } from '@av/client/sites';
import { createSiteSlugIndex, slugShards } from './src/features/sites/site-slug';
import { enrichSitesFromTiles } from './src/features/sites/site-slug-tiles';
import { SITE_PRIOR_VERSIONS, SITE_TILES } from '@av/client/site-version';
import { AIRSPACE_PRODUCTION_TAG_RE } from '../../packages/contracts/src/airspace';
import preact from '@preact/preset-vite';
import { analyticsTag, webAnalytics } from '../../scripts/analytics.js';
import { browserBundleBudget, bundleOverrun, chunkNames, ON_OPEN, reportBundle } from '../../scripts/browser-bundle.js';
import { fixedMetrics } from '../../scripts/fixed-metrics.js';
import { bundledNotices } from '../../scripts/licenses.js';
import { build, defaultClientConditions, defineConfig, loadEnv, type Plugin, type ResolvedConfig } from 'vite';
import { createTilesWorker, resolveCatalog, type TilesEnv } from '../tiles/src/index';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const TOKENS = fileURLToPath(new URL('src/styles/tokens.css', import.meta.url));
const BROWSER_FLOOR = ['safari17.4', 'chrome116', 'firefox124'];

// The browser floor supports modern syntax and block scoping without Safari 10 workarounds.
const terserOptions = { ecma: 2020, safari10: false, compress: { passes: 3, inline: 1 } } as const;

/** Both MapLibre overlay modes use WebGL2. fp64arithmetic.source is WGSL, vs and fs are GLSL. */
function webglFp64(): Plugin {
  const file = '/dist/modules/math/fp64/fp64-arithmetic-wgsl.js';
  const isShader = (id: string) => id.endsWith('/node_modules/@luma.gl/shadertools' + file);
  const importer = (id: string) => id.slice(0, id.lastIndexOf('/') + 1) + 'fp64.js';
  return {
    name: 'webgl-fp64',
    apply: 'build',
    async load(id) {
      if (!isShader(id)) return;
      const pkg = JSON.parse(await readFile(id.slice(0, -file.length) + '/package.json', 'utf8'));
      // Pin the sole consumer, WGSL template and interpolated integer helpers together.
      const fingerprint = createHash('sha256').update(await readFile(importer(id))).update(await readFile(id))
        .update(await readFile(join(id, '..', 'fp64-arithmetic-wgsl-integer.js'))).digest('hex');
      if (pkg.name !== '@luma.gl/shadertools' || pkg.version !== '9.4.2' || fingerprint !== '45ad2558750e8d8e7c59af2f51466447ee4a3c4a12920fc4d096bedcddfd5542') {
        this.error('Recheck the fp64 WGSL export before omitting it');
      }
      return 'export const fp64arithmeticWGSL = null;';
    },
    buildEnd(error) {
      if (error) return;
      const shaders = [...this.getModuleIds()].filter(isShader);
      const info = shaders.length === 1 && this.getModuleInfo(shaders[0]);
      if (!info || info.isEntry || info.dynamicImporters.length || info.importers.length !== 1 || info.importers[0] !== importer(info.id)) {
        this.error('Expected fp64.js to be the sole importer of fp64 WGSL');
      }
    }
  };
}

/** Preconnect to the API origin the app reads from `AV_API_BASE`; local origins need none. */
function apiPreconnect(base: string | undefined) {
  const origin = base ? new URL(base).origin : null;
  return {
    name: 'api-preconnect',
    transformIndexHtml: () => origin && !['localhost', '127.0.0.1'].includes(new URL(origin).hostname)
      ? [{ tag: 'link', attrs: { rel: 'preconnect', href: origin, crossorigin: true }, injectTo: 'head' as const }] : []
  };
}

/** Preconnect to the basemap host (packages/packs/src/sources.ts). Optional satellite tiles stay idle until toggled on. */
function basemapPreconnect(): Plugin {
  return {
    name: 'basemap-preconnect',
    transformIndexHtml: () => [
      { tag: 'link', attrs: { rel: 'preconnect', href: 'https://tiles.openfreemap.org', crossorigin: true }, injectTo: 'head' as const }
    ]
  };
}

function externalOrigin(url: string | undefined): string | null {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try { return new URL(url).origin; } catch { return null; }
}

/**
 * The site's Content-Security-Policy, added to `/*` in the built `_headers` (Cloudflare Pages), the launch Pages
 * Function (`launch-worker.ts`), and `vite preview`, so the smoke run reads the app under it. It names the API origin
 * the build reads (`AV_API_BASE`, the app's same localhost fallback), the basemap hosts in packages/packs/src/sources.ts
 * (OpenFreeMap's tile index names its tile host at runtime), any external `VITE_SATELLITE_TILES` proxy origin,
 * and Cloudflare Web Analytics (`static.cloudflareinsights.com` script, `cloudflareinsights.com` beacon).
 * @internal
 */
export function pagesPolicy(base: string | undefined, satelliteTiles?: string): string {
  const api = new URL(base ?? 'http://localhost:8787').origin, sat = externalOrigin(satelliteTiles);
  const hosts = [api, ...(sat && sat !== api ? [sat] : []), 'https://tiles.openfreemap.org', 'https://tiles.mapterhorn.com'].join(' ');
  return [
    "default-src 'self'", "script-src 'self' https://static.cloudflareinsights.com", "style-src 'self' 'unsafe-inline'",
    `connect-src 'self' ${hosts} https://cloudflareinsights.com`, `img-src 'self' data: blob: ${hosts}`,
    "font-src 'self' data:", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"
  ].join('; ');
}

/** Cloudflare Pages allows at most 100 dynamic redirect rules (splats or placeholders) and 2,000 static rules. @internal */
export const PAGES_MAX_DYNAMIC_REDIRECTS = 100;
const PAGES_MAX_STATIC_REDIRECTS = 2_000;
const SITE_VERSION_RE = /^[0-9a-f]{12}$/;

/**
 * Builds the deployed `_redirects` file with explicit 302 rules from earlier compatible launch catalogue versions
 * and earlier same-format airspace releases to the current ones. Fails closed if any identifier is malformed or
 * if the total exceeds Cloudflare Pages limits.
 * @internal
 */
export function buildRedirects(input: {
  readonly base: string;
  readonly siteVersion: string;
  readonly priorSiteVersions: readonly string[];
  readonly airspaceTag?: string;
  readonly priorAirspaceTags?: readonly string[];
}): string {
  if (!SITE_VERSION_RE.test(input.siteVersion)) throw new Error(`Invalid site version: ${input.siteVersion}`);
  const lines: string[] = [];
  const seenSites = new Set<string>([input.siteVersion]);
  for (const version of input.priorSiteVersions) {
    if (!SITE_VERSION_RE.test(version)) throw new Error(`Invalid site version: ${version}`);
    if (seenSites.has(version)) continue;
    seenSites.add(version);
    lines.push(`/sites/${version}/* /sites/${input.siteVersion}/:splat 302`);
  }
  const priorAirspace = (input.priorAirspaceTags ?? []).filter(Boolean);
  if (priorAirspace.length > 0) {
    if (!input.airspaceTag) throw new Error('Missing current airspace tag for AV_AIRSPACE_REDIRECTS');
    if (!AIRSPACE_PRODUCTION_TAG_RE.test(input.airspaceTag)) throw new Error(`Invalid airspace tag: ${input.airspaceTag}`);
    const seenAirspace = new Set<string>([input.airspaceTag]);
    for (const tag of priorAirspace) {
      if (!AIRSPACE_PRODUCTION_TAG_RE.test(tag)) throw new Error(`Invalid airspace tag: ${tag}`);
      if (seenAirspace.has(tag)) continue;
      seenAirspace.add(tag);
      lines.push(`/airspace/${tag}/* /airspace/${input.airspaceTag}/:splat 302`);
    }
  }
  const baseTrimmed = input.base.trimEnd();
  const body = [...(baseTrimmed ? [baseTrimmed] : []), ...lines].join('\n') + '\n';
  let dynamicCount = 0, staticCount = 0;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [source = '', target = ''] = line.split(/\s+/);
    if (/[*:]/.test(source) || /[*:]/.test(target)) dynamicCount++;
    else staticCount++;
  }
  if (dynamicCount > PAGES_MAX_DYNAMIC_REDIRECTS) {
    throw new Error(`_redirects has ${dynamicCount} dynamic rules, exceeding Cloudflare Pages limit of ${PAGES_MAX_DYNAMIC_REDIRECTS}`);
  }
  if (staticCount > PAGES_MAX_STATIC_REDIRECTS) {
    throw new Error(`_redirects has ${staticCount} static rules, exceeding Cloudflare Pages limit of ${PAGES_MAX_STATIC_REDIRECTS}`);
  }
  return body;
}

function versionRedirects(airspaceTag: string | undefined, priorAirspaceTags: readonly string[]): Plugin {
  let outDir: string;
  return {
    name: 'version-redirects',
    apply: 'build',
    configResolved(resolved) { outDir = resolve(resolved.root, resolved.build.outDir); },
    writeBundle: {
      order: 'post', sequential: true,
      async handler() {
        const path = join(outDir, '_redirects');
        const base = await readFile(path, 'utf8');
        await writeFile(path, buildRedirects({
          base,
          siteVersion: SITE_TILES.version,
          priorSiteVersions: SITE_PRIOR_VERSIONS,
          airspaceTag,
          priorAirspaceTags
        }));
      }
    }
  };
}

interface LaunchPreload {
  scripts: string[];
  styles: string[];
  catalog: string;
}

function contentSecurityPolicy(base: string | undefined, satelliteTiles: string | undefined, preload: LaunchPreload): Plugin {
  const policy = pagesPolicy(base, satelliteTiles);
  let config: ResolvedConfig, outDir: string;
  return {
    name: 'content-security-policy',
    configResolved(resolved) { config = resolved; outDir = resolve(config.root, config.build.outDir); },
    // The policy the served build was written with, so a preview without `AV_API_BASE` still matches its API.
    configurePreviewServer: server => {
      const headers = join(outDir, '_headers'), served = existsSync(headers) ? /^ {2}Content-Security-Policy: (.+)$/m.exec(readFileSync(headers, 'utf8'))?.[1] : undefined;
      server.middlewares.use((_request, response, next) => { response.setHeader('Content-Security-Policy', served ?? policy); next(); });
    },
    writeBundle: {
      order: 'post', sequential: true,
      async handler() {
        const path = join(outDir, '_headers'), headers = await readFile(path, 'utf8');
        if (!/^\/\*\r?\n/.test(headers)) throw new Error('_headers must open with the /* rule');
        await writeFile(path, headers.replace(/^\/\*\r?\n/, `/*\n  Content-Security-Policy: ${policy}\n`));
        await launchPreviews(config.root, outDir, policy, preload);
      }
    }
  };
}

function launchIndex(dir: string) {
  const body = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
  const sites = enrichSitesFromTiles(decodeIndex(body).sites, key => {
    const file = join(dir, `${key}.json`);
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
  });
  const index = createSiteSlugIndex(sites);
  if (!index.bySlug.size) throw new Error('Missing launch catalog');
  return index;
}

/** Build the launch-only Pages Function once from the same slug index and HTML as the client. */
async function launchPreviews(root: string, dist: string, policy: string, preload: LaunchPreload): Promise<void> {
  if (!preload.scripts.length) throw new Error('Missing launch page preload');
  const dir = join(dist, 'sites', SITE_TILES.version);
  const index = launchIndex(dir);
  for (const [file, body] of slugShards(index)) await writeFile(join(dir, file), body);
  // The client uses .js specifiers for TypeScript sources that Node loads outside Vite.
  const { tsImport } = await import('tsx/esm/api');
  const { resolveSiteTimeZone }: typeof import('@av/client/timezone') = await tsImport('@av/client/timezone', import.meta.url);
  const names = Object.fromEntries([...index.bySlug].map(([slug, site]) =>
    [slug, [site.english || site.name, [site.regionEnglish || site.region, site.country].filter(Boolean).join(', '), resolveSiteTimeZone(site.lat, site.lon).timeZone]]));
  const shell = await readFile(join(dist, 'launches.html'), 'utf8');
  const analytics = analyticsTag();
  const revision = SITE_TILES.version + '-' + createHash('sha256').update(shell).update(analytics).update(JSON.stringify(preload)).digest('hex').slice(0, 16);
  await build({
    configFile: false, root, publicDir: false, logLevel: 'warn',
    define: { LAUNCH_HEAD: JSON.stringify({ names, revision, shell, policy, analytics, preload }) },
    build: {
      outDir: dist, emptyOutDir: false, target: 'es2022',
      lib: { entry: resolve(root, 'launch-worker.ts'), formats: ['es'], fileName: () => '_worker.js' }
    }
  });
}

/** The modules the first forecast needs beyond the entry: the preload list and the bundle budget both use them. */
const FIRST_FORECAST_MODULES = /\/src\/(?:shell\/app\.tsx|app\/create-preview-app\.ts)$/;
const LAUNCH_PAGE_MODULE = /\/src\/features\/launches\/launch-page\.tsx$/;
/** Keep map libraries cached across app deploys. */
const VENDOR_CHUNKS: readonly (readonly [name: string, pattern: RegExp])[] = [
  ['maplibre', /\/node_modules\/maplibre-gl\//],
  ['deck', /\/node_modules\/(?:@deck\.gl|@luma\.gl|@math\.gl|@loaders\.gl|@probe\.gl|mjolnir\.js)\//]
];
/** MapLibre's worker script, which the bundle emits as an asset (`?worker&url`). */
const MAPLIBRE_WORKER = /\/maplibre-gl-worker-[\w-]+\.js$/;

// Both pages list every stylesheet in the service worker. Keep their content hashes and omit component names.
const assetFileNames = ({ names }: { names: readonly string[] }) =>
  names.some(name => name.endsWith('.css')) ? 'assets/s-[hash][extname]' : 'assets/[name]-[hash][extname]';

/**
 * The entry imports the map and app chunks dynamically, so the browser would only find them once
 * the entry has run. Preload them, and everything they import, from the HTML, and prefetch the
 * MapLibre worker into the HTTP cache: all download while discovery waits on the API. Other
 * dynamic imports (route planner, perf readout) download on use.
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
        if (!bundle || !chunk?.facadeModuleId) return [];
        const chunks = new Map(Object.values(bundle).flatMap(item => item.type === 'chunk' ? [[item.fileName, item] as const] : []));
        if (chunk.facadeModuleId === fileURLToPath(new URL('windgram-fixtures.html', import.meta.url))) {
          // Guard the auxiliary fixtures entry against a chunk-merge back-import cycle (deadlocks if entry awaits it).
          const seen = new Set<string>(), visit = (file: string) => {
            if (seen.has(file)) return;
            seen.add(file);
            for (const next of chunks.get(file)?.imports ?? []) {
              if (next === chunk.fileName) throw new Error(`Auxiliary entry windgram-fixtures.html back-imported through ${file}`);
              visit(next);
            }
          };
          for (const file of chunk.dynamicImports) visit(file);
          return [];
        }
        if (chunk.facadeModuleId !== fileURLToPath(new URL('index.html', import.meta.url))) return [];
        const loaded = new Set<string>(), visit = (file: string) => {
          if (loaded.has(file)) return;
          loaded.add(file);
          for (const next of chunks.get(file)?.imports ?? []) visit(next);
        };
        visit(chunk.fileName);
        const eager = new Set(loaded), preload = new Set<string>();
        for (const file of chunk.dynamicImports) if (chunks.get(file)?.moduleIds.some(id => FIRST_FORECAST_MODULES.test(id.replaceAll('\\', '/')))) visit(file);
        for (const file of loaded) if (!eager.has(file)) {
          // The entry awaits this graph at top level. An import back to the entry stalls first paint forever.
          if (chunks.get(file)?.imports.includes(chunk.fileName)) throw new Error(`First forecast imports its waiting entry through ${file}`);
          preload.add(file);
        }
        const worker = Object.keys(bundle).find(file => MAPLIBRE_WORKER.test(file));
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

/**
 * Builds `src/sw/sw.ts` to `/sw.js` after the app, with the precache list:
 * the page, the web manifest and icons by content hash, and every hashed script and stylesheet except the 3D view's
 * (docs/decisions/0006-service-worker.md).
 */
function serviceWorker(base: string | undefined, preload: LaunchPreload): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'service-worker',
    apply: 'build',
    configResolved(resolved) { config = resolved; },
    async writeBundle(_options, bundle) {
      const page = Object.values(bundle).find(item => item.type === 'chunk' && item.facadeModuleId === fileURLToPath(new URL('index.html', import.meta.url)));
      if (!page) return;
      // Everything the page can load: its chunks and their styles (including dynamic-only pure-CSS assets whose empty JS
      // chunk Vite deletes before writeBundle), and the worker scripts emitted as assets.
      const cssAssets = Object.keys(bundle).filter(file => bundle[file]?.type === 'asset' && file.endsWith('.css'));
      const files = new Set<string>(), visit = (file: string) => {
        const item = bundle[file];
        if (files.has(file) || item?.type !== 'chunk' || file.startsWith(`assets/${ON_OPEN}`)) return;
        files.add(file);
        for (const style of item.viteMetadata?.importedCss ?? []) files.add(style);
        for (const style of cssAssets) if (item.code.includes(style)) files.add(style);
        for (const next of [...item.imports, ...item.dynamicImports]) visit(next);
      };
      visit(page.fileName);
      for (const item of Object.values(bundle)) if (item.type === 'asset' && /\.js$/.test(item.fileName)) files.add(item.fileName);
      const dist = resolve(config.root, config.build.outDir);
      await launchesBundle(base, config, dist, files, preload);
      await buildWorker(config, dist, files);
    }
  };
}

export interface WorkerOptions {
  /** Extra precached files relative to `dist` (such as `v2/index.html` and `v2/manifest.webmanifest` when v2 is at `/`). */
  readonly pages?: readonly string[];
  /** Revision hash for the secondary `/v2/` cache (`av-v2-<rev>`), or null/empty when absent or already in `__SHELL_PAGES`. */
  readonly v2Revision?: string | null;
}

/** Builds `/sw.js` with the pages and the hashed `files` in `dist`. `scripts/fronts.ts` builds it again for both fronts. */
export async function buildWorker(
  config: Pick<ResolvedConfig, 'root' | 'mode' | 'envPrefix'>,
  dist: string,
  files: ReadonlySet<string>,
  options: WorkerOptions = {}
): Promise<void> {
  const revised = async (file: string) => ({ url: `/${file}`, revision: createHash('sha256').update(await readFile(join(dist, file))).digest('hex').slice(0, 16) });
  const pages = ['index.html', 'launches.html', 'manifest.webmanifest', 'boot-error.js', 'icons/icon-192.png', 'icons/icon-512.png', ...(options.pages ?? [])];
  const precache = await Promise.all(pages.map(revised));
  const sortedFiles = [...files].sort();
  const assets = sortedFiles.map(file => `/${file}`);
  const packedAssets = sortedFiles.map(file => file.startsWith('assets/') ? file.slice(7) : `/${file}`).join(' ');
  if (process.env.AV_BUNDLE_REPORT) {
    let total = 0, workers = 0;
    for (const url of [...precache.map(entry => entry.url), ...assets]) {
      const bytes = gzipSync(await readFile(join(dist, url))).byteLength;
      total += bytes;
      if (/[-.]worker-[\w-]+\.js$/.test(url)) workers += bytes;
    }
    reportBundle([['Full precache', total], ['Precached workers', workers]]);
  }
  await build({
    configFile: false, root: config.root, mode: config.mode, envPrefix: config.envPrefix, publicDir: false, logLevel: 'warn',
    define: {
      'self.__SHELL_PAGES': JSON.stringify(precache),
      'self.__SHELL_ASSETS': JSON.stringify(packedAssets)
    },
    plugins: [swBudget(SW_BUDGET_BYTES)],
    build: { outDir: dist, emptyOutDir: false, minify: 'terser', target: BROWSER_FLOOR, sourcemap: true,
      terserOptions,
      // Keep the /v2/ cache path in standalone builds so their budget includes it.
      rollupOptions: { output: { banner: `self.__V2_REV=${JSON.stringify(options.v2Revision ?? '')};` } },
      lib: { entry: resolve(config.root, 'src/sw/sw.ts'), formats: ['iife'], name: 'sw', fileName: () => 'sw.js' } }
  });
}

/**
 * gzip budget for the service worker script. Its precache list names every hashed chunk, so the bytes move with chunk
 * names, up to 17 either way, and the production API address is longer than a fixture build's.
 */
const SW_BUDGET_BYTES = 12_330;
function swBudget(limit: number): Plugin {
  return {
    name: 'sw-budget',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue;
        const bytes = gzipSync(output.code).byteLength;
        reportBundle([['Service worker', bytes, limit]]);
        if (bytes > limit) bundleOverrun(this, `Service worker budget exceeded: ${bytes}/${limit} B gzip`);
      }
    }
  };
}

/** The standalone launch graph stays free of MapLibre. Collect its assets before building the worker. */
async function launchesBundle(base: string | undefined, config: ResolvedConfig, dist: string, files: Set<string>, preload: LaunchPreload): Promise<void> {
  await build({
    configFile: false, root: config.root, mode: config.mode, envPrefix: config.envPrefix, publicDir: false, logLevel: 'warn',
    define: { 'import.meta.env.LAUNCHES': true },
    plugins: [
      preact(), fixedMetrics(TOKENS), apiPreconnect(base),
      browserBundleBudget({ entry: 66_200, firstForecast: 66_200, lazy: 163_400,
        features: [{ entries: [/\/features\/packs\/launch-offline\.tsx$/], label: 'Launch downloads', limit: 21_400 }],
        css: { entry: 5_800, firstForecast: 5_800, lazy: 13_000 } }),
      {
        name: 'launch-precache',
        transformIndexHtml: {
          order: 'post',
          handler(_html, { bundle, chunk }) {
            if (!bundle || !chunk) throw new Error('Missing launch graph');
            const assets: string[] = [];
            const chunks = new Map(Object.values(bundle).flatMap(item => item.type === 'chunk' ? [[item.fileName, item] as const] : []));
            for (const item of Object.values(bundle)) {
              if (item.type === 'chunk' && item.moduleIds.some(id => /node_modules\/(?:maplibre-gl|@deck\.gl)\//.test(id))) throw new Error('Map library in launch page');
              if (!/\.(js|css)$/.test(item.fileName)) continue;
              files.add(item.fileName);
              assets.push('/' + item.fileName);
            }
            const loaded = new Set<string>(), visit = (file: string) => {
              if (loaded.has(file)) return;
              loaded.add(file);
              for (const next of chunks.get(file)?.imports ?? []) visit(next);
            };
            visit(chunk.fileName);
            const eager = new Set(loaded);
            for (const file of chunk.dynamicImports) {
              if (chunks.get(file)?.moduleIds.some(id => LAUNCH_PAGE_MODULE.test(id.replaceAll('\\', '/')))) visit(file);
            }
            const scripts = [...loaded].filter(file => !eager.has(file));
            if (!scripts.length) throw new Error('Missing launch page chunk');
            const eagerStyles = new Set([...eager].flatMap(file => [...chunks.get(file)?.viteMetadata?.importedCss ?? []]));
            const styles = [...new Set(scripts.flatMap(file => [...chunks.get(file)?.viteMetadata?.importedCss ?? []]))]
              .filter(file => !eagerStyles.has(file));
            preload.scripts = scripts.map(file => '/' + file);
            preload.styles = styles.map(file => '/' + file);
            return [{ tag: 'meta', attrs: { name: 'launch-assets', content: assets.join(' ') } }];
          }
        }
      }
    ],
    build: {
      modulePreload: { polyfill: false },
      outDir: dist, emptyOutDir: false, minify: config.build.minify, target: BROWSER_FLOOR, cssTarget: BROWSER_FLOOR, sourcemap: Boolean(config.build.sourcemap),
      terserOptions,
      rollupOptions: { output: { assetFileNames, chunkFileNames: 'assets/l-[hash].js', experimentalMinChunkSize: 8192 }, input: fileURLToPath(new URL('launches.html', import.meta.url)) }
    }
  });
}

/** Serve the generic launch shell for local development. */
function launchesRewrite(): Plugin {
  const rewrite = (req: { url?: string }, _res: unknown, next: () => void) => {
    if (req.url && /^\/launches(?:\/[^?]*)?(?:\?.*)?$/.test(req.url)) {
      const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      req.url = `/launches.html${query}`;
    }
    next();
  };
  return {
    name: 'launches-rewrite',
    configureServer(server) {
      server.middlewares.use(rewrite);
      let shards: Map<string, string> | undefined;
      server.middlewares.use(`/sites/${SITE_TILES.version}/`, (req, res, next) => {
        const file = req.url?.slice(1).split('?')[0] ?? '';
        if (!/^slug-[0-9a-f]\.json$/.test(file)) return next();
        shards ??= slugShards(launchIndex(join(server.config.publicDir, 'sites', SITE_TILES.version)));
        res.setHeader('Content-Type', 'application/json');
        res.end(shards.get(file));
      });
    },
    configurePreviewServer(server) { server.middlewares.use(rewrite); }
  };
}

const APP_ROOT = fileURLToPath(new URL('.', import.meta.url));
const apiBase = (mode: string): string | undefined => process.env.AV_API_BASE ?? loadEnv(mode, APP_ROOT, 'AV_API_BASE').AV_API_BASE;
const satelliteTilesEnv = (mode: string): string | undefined =>
  process.env.VITE_SATELLITE_TILES ?? loadEnv(mode, APP_ROOT, 'VITE_').VITE_SATELLITE_TILES;

/** Mounts `@av/tiles` at `/tiles/` during local `vite` development. */
function localTilesProxy(mode: string): Plugin {
  const rawEnv = { ...loadEnv(mode, APP_ROOT, ''), ...process.env };
  const workerEnv: TilesEnv = {
    AV_LOCAL_DEVELOPMENT: 'true',
    AV_REGIONAL_ORTHO: rawEnv.AV_REGIONAL_ORTHO,
    AV_SEASONAL_PRESET: rawEnv.AV_SEASONAL_PRESET,
    SATELLITE_CONFIG: rawEnv.SATELLITE_CONFIG,
    LINZ_API_KEY: rawEnv.LINZ_API_KEY,
    MAPTILER_API_KEY: rawEnv.MAPTILER_API_KEY,
    MAPBOX_ACCESS_TOKEN: rawEnv.MAPBOX_ACCESS_TOKEN,
    CDSE_WMTS_INSTANCE_ID: rawEnv.CDSE_WMTS_INSTANCE_ID,
    SATELLITE_TILE_URL: rawEnv.SATELLITE_TILE_URL,
    SATELLITE_API_KEY: rawEnv.SATELLITE_API_KEY,
    SATELLITE_MAX_ZOOM: rawEnv.SATELLITE_MAX_ZOOM,
    SATELLITE_TILE_SIZE: rawEnv.SATELLITE_TILE_SIZE,
    SATELLITE_ATTRIBUTION: rawEnv.SATELLITE_ATTRIBUTION,
    SATELLITE_SEASONAL_URL: rawEnv.SATELLITE_SEASONAL_URL,
    SATELLITE_SEASONAL_KEY: rawEnv.SATELLITE_SEASONAL_KEY,
    SATELLITE_SEASONAL_ATTRIBUTION: rawEnv.SATELLITE_SEASONAL_ATTRIBUTION,
    SATELLITE_SEASONAL_MAX_ZOOM: rawEnv.SATELLITE_SEASONAL_MAX_ZOOM
  };
  const resolved = resolveCatalog(workerEnv);
  const catalog = resolved.ok ? resolved.catalog : null;
  const worker = createTilesWorker({ cache: null });
  const handle = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url || !req.url.startsWith('/tiles/')) { next(); return; }
    const target = new URL(req.url.slice('/tiles'.length) || '/', `http://${req.headers.host ?? 'localhost:5173'}`);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(', '));
    }
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    void worker.fetch(new Request(target.href, { method: req.method ?? 'GET', headers, signal: abort.signal }), workerEnv)
      .then(async reply => {
        if (res.writableEnded || res.destroyed) return;
        res.statusCode = reply.status;
        reply.headers.forEach((value, key) => res.setHeader(key, value));
        res.end(Buffer.from(await reply.arrayBuffer()));
      }, () => {
        if (!res.headersSent && !res.writableEnded && !res.destroyed) { res.statusCode = 502; res.end(); }
      });
  };
  return {
    name: 'local-tiles-proxy',
    config(_userConfig, { command }) {
      if (command !== 'serve' || rawEnv.VITE_OFFLINE_FIXTURE === 'true') return;
      if (!rawEnv.VITE_SATELLITE_TILES && catalog) {
        return {
          define: {
            'import.meta.env.VITE_SATELLITE_TILES': JSON.stringify('/tiles/v1/satellite/{mode}/{z}/{x}/{y}'),
            'import.meta.env.VITE_SATELLITE_CREDIT': JSON.stringify(rawEnv.VITE_SATELLITE_CREDIT ?? catalog.attribution)
          }
        };
      }
      return undefined;
    },
    configureServer(server) { server.middlewares.use(handle); }
  };
}

const airspaceTagEnv = (mode: string): string | undefined =>
  process.env.VITE_AIRSPACE ?? loadEnv(mode, APP_ROOT, 'VITE_').VITE_AIRSPACE;
const priorAirspaceEnv = (): string[] =>
  (process.env.AV_AIRSPACE_REDIRECTS ?? '').split(',').map(tag => tag.trim()).filter(Boolean);

export default defineConfig(({ mode }) => {
  const base = apiBase(mode);
  const launchPreload: LaunchPreload = {
    scripts: [],
    styles: [],
    catalog: `${(base ?? 'http://localhost:8787').replace(/\/+$/, '')}/v1/catalog`
  };
  return {
  // MapLibre uses WebGL2 for both interleaved and overlaid rendering.
  resolve: { conditions: [...defaultClientConditions, 'visgl:webgl-only'] },
  envPrefix: ['VITE_', 'AV_API_BASE'],
  // Budgets: gzip as CI builds (ci.yml's env). How a cap moves: docs/preview-performance.md#bundle-caps.
  // The first forecast counts MapLibre GL and the pinned @deck.gl/* and @luma.gl/* wind renderer; the MapLibre worker is
  // prefetched beside it.
  plugins: [preact(), fixedMetrics(TOKENS), webglFp64(), localTilesProxy(mode), launchesRewrite(), preloadFirstForecast(), apiPreconnect(base), basemapPreconnect(), webAnalytics(), contentSecurityPolicy(base, satelliteTilesEnv(mode), launchPreload), versionRedirects(airspaceTagEnv(mode), priorAirspaceEnv()), browserBundleBudget({ entry: 74_000, firstForecast: 802_700, lazy: 280_000,
    features: [
      { entries: [/\/app\/glide-wiring\.ts$/], label: 'Glide', limit: 16_800, css: 2_900 },
      { entries: [/\/packages\/route3d\/src\/index\.ts$/], label: '3D view', limit: 260_000 },
      { entries: [/\/features\/airspace\/airspace-inspector\.tsx$/], label: 'Airspace inspector', limit: 6_000, css: 1_200 },
      { entries: [/\/features\/route\/wave-transect\.tsx$/], label: 'Wave transect', limit: 6_500 },
      { entries: [/\/features\/ridge\/ridge-install\.ts$/], label: 'Ridge', limit: 5_100 },
      { entries: [/\/features\/xc\/xc-install\.tsx$/, /\/features\/route\/route-suggestions\.tsx$/], label: 'XC reach', limit: 9_600 },
      { entries: [/\/features\/route\/route-xc-card\.tsx$/], label: 'FAI rings', limit: 4_500 },
      // Lazy Guide dialog, lightweight chart keys, and synthetic Windgram example generator, loaded on Settings -> Guide.
      { entries: [/\/features\/guide\/guide-view\.tsx$/, /\/packages\/windgram\/src\/fixtures\/guide-examples\.ts$/], label: 'Guide', limit: 21_500, css: 3_500 },
      // Layers, Key, Settings and Help: loaded after the first forecast.
      { entries: [/\/shell\/sheets\.tsx$/], label: 'Sheets', limit: 8_100, css: 3_500 }
    ],
    worker: { file: MAPLIBRE_WORKER, limit: 152_000 }, firstForecastModules: FIRST_FORECAST_MODULES, auxiliaryEntries: /\/windgram-fixtures\.html$/, css: { entry: 14_500, firstForecast: 18_500, lazy: 21_600 } }), bundledNotices({ fileName: 'THIRD_PARTY_NOTICES.txt' }), serviceWorker(base, launchPreload)],
  build: {
    modulePreload: { polyfill: false },
    minify: 'terser',
    terserOptions,
    // The browser floor in README.md; CSS is lowered to it too.
    target: BROWSER_FLOOR,
    cssTarget: BROWSER_FLOOR,
    sourcemap: 'hidden',
    outDir: 'dist',
    rollupOptions: {
      input: ['index.html', 'windgram-fixtures.html'].map(page => fileURLToPath(new URL(page, import.meta.url))),
      output: {
        assetFileNames,
        chunkFileNames: chunkNames('m'),
        experimentalMinChunkSize: 2048,
        // Vite preloads static dependencies from the HTML and at each dynamic import.
        hoistTransitiveImports: false,
        onlyExplicitManualChunks: true,
        manualChunks: id => {
          const path = id.replaceAll('\\', '/');
          // A new lazy importer can split the entry's shared dependencies and pull other chunks into startup.
          if (/\/src\/(?:client-(?:auto|outlook|time)|site-version|wind-data|platform\/(?:storage|connection))\.ts$/.test(path)
            || /\/features\/(?:airspace\/airspace-release|navigation\/(?:stored-view|query-model)|packs\/pack-shell|timeline\/timeline-model)\.ts$/.test(path)) return 'startup';
          if (path.endsWith('/src/ui/distance.ts')) return 'distance';
          if (path.endsWith('/src/platform/perf-readout.ts')) return 'perf-readout';
          // Keep Guide's synthetic examples and chart keys in their dynamic entry chunk so auxiliary gallery.ts never splits them into Lazy JS.
          if (/\/packages\/(?:windgram\/src\/(?:chart-keys|fixtures\/(?:guide-examples|scenarios|sounding))|soaring\/src\/(?:column|native))\.ts$/.test(path)) return 'guide-examples';
          // Auxiliary windgram-fixtures.html modules stay isolated so experimentalMinChunkSize never merges app chunks into them.
          // `windgram-theme.ts` stays here only while `fixtures/gallery.ts` is its sole runtime importer (all app code uses `import type`).
          const realFixture = /\/packages\/windgram\/src\/fixtures\/real\/([^/]+)\.json$/.exec(path);
          if (realFixture) return `fixture-${realFixture[1]}`;
          if (/\/packages\/windgram\/src\/(?:fixtures\/(?:gallery|real)|windgram-theme)\.ts$/.test(path)) return 'windgram-fixtures';
          // Both modules load together on every first forecast.
          if (FIRST_FORECAST_MODULES.test(path)) return 'forecast';
          // The deck chunk imports Vite's preload helper; alone, the helper keeps app code and stylesheet hashes out of the deck chunk's name.
          if (path === '\0vite/preload-helper.js') return 'preload';
          return VENDOR_CHUNKS.find(([, pattern]) => pattern.test(path))?.[0];
        }
      }
    }
  }
  };
});
