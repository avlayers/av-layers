import preact from '@preact/preset-vite';
import { browserBundleBudget } from '../../scripts/browser-bundle.js';
import { build, defineConfig, loadEnv, type Plugin, type ResolvedConfig } from 'vite';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const BROWSER_FLOOR = ['safari17.4', 'chrome116', 'firefox124'];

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
 * The site's Content-Security-Policy, added to `/*` in the built `_headers` (Cloudflare Pages) and served by `vite preview`,
 * so the smoke run reads the app under it. It names the API origin the build reads (`AV_API_BASE`, the app's same
 * localhost fallback) and the basemap hosts in features/map (basemap.ts, dem.ts; OpenFreeMap's tile index names its tile
 * host at runtime). A new host, or a Cloudflare script injection such as Web Analytics, goes here too.
 */
function contentSecurityPolicy(base: string | undefined): Plugin {
  const api = new URL(base ?? 'http://localhost:8787').origin, hosts = `${api} https://tiles.openfreemap.org https://tiles.mapterhorn.com`;
  const policy = [
    "default-src 'self'", "style-src 'self' 'unsafe-inline'", `connect-src 'self' ${hosts}`, `img-src 'self' data: blob: ${hosts}`,
    "font-src 'self' data:", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"
  ].join('; ');
  let outDir = 'dist', building = false;
  return {
    name: 'content-security-policy',
    configResolved: config => { outDir = resolve(config.root, config.build.outDir); building = config.command === 'build'; },
    // The policy the served build was written with, so a preview without `AV_API_BASE` still matches its API.
    configurePreviewServer: server => {
      const headers = join(outDir, '_headers'), served = existsSync(headers) ? /^ {2}Content-Security-Policy: (.+)$/m.exec(readFileSync(headers, 'utf8'))?.[1] : undefined;
      server.middlewares.use((_request, response, next) => { response.setHeader('Content-Security-Policy', served ?? policy); next(); });
    },
    async closeBundle() {
      if (!building) return;
      const path = join(outDir, '_headers'), headers = await readFile(path, 'utf8');
      if (!/^\/\*\r?\n/.test(headers)) throw new Error('_headers must open with the /* rule');
      await writeFile(path, headers.replace(/^\/\*\r?\n/, `/*\n  Content-Security-Policy: ${policy}\n`));
    }
  };
}

/** The modules the first forecast needs beyond the entry: the preload list and the bundle budget both use them. */
const FIRST_FORECAST_MODULES = /\/src\/(?:app\.tsx|app\/create-preview-app\.ts)$/;
/** MapLibre's worker script, which the bundle emits as an asset (`?worker&url`). */
const MAPLIBRE_WORKER = /\/maplibre-gl-worker-[\w-]+\.js$/;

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
        if (!bundle || chunk?.facadeModuleId !== fileURLToPath(new URL('index.html', import.meta.url))) return [];
        const chunks = new Map(Object.values(bundle).flatMap(item => item.type === 'chunk' ? [[item.fileName, item] as const] : []));
        const loaded = new Set<string>(), visit = (file: string) => {
          if (loaded.has(file)) return;
          loaded.add(file);
          for (const next of chunks.get(file)?.imports ?? []) visit(next);
        };
        visit(chunk.fileName);
        const eager = new Set(loaded), preload = new Set<string>();
        for (const file of chunk.dynamicImports) if (chunks.get(file)?.moduleIds.some(id => FIRST_FORECAST_MODULES.test(id.replaceAll('\\', '/')))) visit(file);
        for (const file of loaded) if (!eager.has(file)) preload.add(file);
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
 * Builds `src/sw/sw.ts` to `/sw.js` after the app, with the precache list as `self.__WB_MANIFEST`:
 * the page, the web manifest and icons by content hash, and every hashed script and stylesheet
 * (docs/decisions/0006-service-worker.md).
 */
function serviceWorker(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'service-worker',
    apply: 'build',
    configResolved(resolved) { config = resolved; },
    async writeBundle(_options, bundle) {
      const page = Object.values(bundle).find(item => item.type === 'chunk' && item.facadeModuleId === fileURLToPath(new URL('index.html', import.meta.url)));
      if (!page) return;
      // Everything the page can load: its chunks and their styles, and the worker scripts, which the bundle emits as assets.
      const files = new Set<string>(), visit = (file: string) => {
        const item = bundle[file];
        if (files.has(file) || item?.type !== 'chunk') return;
        files.add(file);
        for (const style of item.viteMetadata?.importedCss ?? []) files.add(style);
        for (const next of [...item.imports, ...item.dynamicImports]) visit(next);
      };
      visit(page.fileName);
      for (const item of Object.values(bundle)) if (item.type === 'asset' && /\.js$/.test(item.fileName)) files.add(item.fileName);
      const dist = resolve(config.root, config.build.outDir);
      const revised = async (file: string) => ({ url: `/${file}`, revision: createHash('sha256').update(await readFile(join(dist, file))).digest('hex').slice(0, 16) });
      const precache = [...await Promise.all(['index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'].map(revised)), ...[...files].sort().map(file => ({ url: `/${file}`, revision: null }))];
      await build({
        configFile: false, root: config.root, mode: config.mode, envPrefix: config.envPrefix, publicDir: false, logLevel: 'warn',
        define: { 'self.__WB_MANIFEST': JSON.stringify(precache), 'process.env.NODE_ENV': JSON.stringify('production') },
        plugins: [swBudget(SW_BUDGET_BYTES)],
        build: { outDir: dist, emptyOutDir: false, minify: 'terser', target: BROWSER_FLOOR, sourcemap: true,
          lib: { entry: resolve(config.root, 'src/sw/sw.ts'), formats: ['iife'], name: 'sw', fileName: () => 'sw.js' } }
      });
    }
  };
}

/**
 * gzip budget for the service worker script. Fixture build 9,228 B; the production API address is longer. Its precache
 * list names every hashed chunk, so the bytes move with chunk names: 10,002 B as CI builds after the route airspace readout,
 * 10,051 B with the point card's airspace box; 10,111 B with the offline-download fixes (B6: discovery marks, waiting worker
 * defers to other windows, and its chunks' names), against main 1515518 at 10,043 B.
 */
const SW_BUDGET_BYTES = 10_150;
function swBudget(limit: number): Plugin {
  return {
    name: 'sw-budget',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        const bytes = output.type === 'chunk' ? gzipSync(output.code).byteLength : 0;
        if (bytes > limit) this.error(`Service worker budget exceeded: ${bytes}/${limit} B gzip`);
      }
    }
  };
}

const apiBase = (mode: string): string | undefined => process.env.AV_API_BASE ?? loadEnv(mode, process.cwd(), 'AV_API_BASE').AV_API_BASE;

export default defineConfig(({ mode }) => ({
  envPrefix: ['VITE_', 'AV_API_BASE'],
  // First-forecast budget includes MapLibre GL plus the pinned @deck.gl/* and @luma.gl/* wind renderer. The MapLibre
  // worker, prefetched beside it, measured 146,670 B gzip (6.16.0). Series warming with saved places: entry 83,451 B,
  // first forecast 751,789 B, CSS 14,447 B (entry CSS 11,684 B), lazy chunks 169,799 B, CSS 12,724 B. The Windgram time
  // track and the route sheet's peek handle took lazy chunks from 171,980 B to 173,202 B; the
  // Sounding (#297) to 179,406 B, lazy CSS 12,782 B to 13,761 B. Point and route readers on the map prefix took lazy
  // chunks from 179,760 B to 179,798 B. Outlook chips and the outlook Windgram (7-day PR B), with the rail's
  // outlook rule loaded only for a build with frames past the map, to 182,408 B (review 2's fixes); first forecast
  // 756,385 B to 757,476 B under its unchanged limit. The regional rail's link to the GFS outlook (7-day PR E) took lazy
  // chunks from 182,408 B to 182,966 B, and first forecast to 757,846 B under its unchanged limit. Its review 1 (the
  // link labelled `More days from GFS ›` and sized by the lazy outlook code, the view keeping its hour) took lazy chunks to
  // 183,041 B (+75 B, limit +100 B) and first forecast to 757,973 B under its unchanged limit. Route ground speed by the
  // wind triangle, each sample's stretch at its own speed (the leg's harmonic mean), with the verdict's badge hint, took
  // lazy chunks to 183,384 B (+343 B, limit +300 B) and first forecast to 757,974 B under its unchanged limit; its
  // review 2 (columns timed at the shown leg speeds, the badge read on the slowest stretch) to 183,399 B and 757,976 B;
  // its review 3 (moved columns read again, the hour row from the profile's own start, the badge on the stretch losing
  // the most time) to 183,489 B (+90 B, limit +200 B to 183,600 B) and 757,976 B under its unchanged limit.
  // The packs panel's iOS-tab line `Add to Home Screen to keep downloads` (#310) took lazy chunks to 183,707 B (+218 B, limit +200 B to 183,800 B).
  // Contract schemas on `zod/mini` took the entry from 84,555 B to 68,900 B and first forecast from 757,973 B to
  // 742,328 B (limit 758,000 B to 743,000 B); merged with the route and packs changes, lazy chunks measure 183,768 B under their unchanged limit.
  // Field and star reasons on touch (#309) took first forecast to 742,396 B (+68 B) and lazy chunks to 183,792 B under unchanged limits.
  // Launch fit reading the launch gust (#309, an unread gust at best cross, off launches shown in search) took first forecast to 742,662 B (+334 B) and lazy chunks to 183,745 B, under their unchanged limits.
  // Merged with the touch reasons: first forecast 742,724 B, lazy chunks 183,737 B, under unchanged limits.
  // Moving shared modules out of features/raster took first forecast from 742,906 B to 742,612 B. The CPU lift fallback (raster retirement 2/4) keeps its colouring in a lazy chunk: first forecast 742,817 B under its unchanged limit, lazy chunks 183,769 B to 185,858 B (+2,089 B, limit +2,160 B to 185,960 B).
  // Its review fixes (finished slices while scrubbing, reused lattice and images, retries, settle from the overlay) took lazy chunks to 186,231 B (+373 B, limit +370 B to 186,330 B); first forecast 742,840 B under its unchanged limit.
  // Merged with the Sounding beside Windgram (#328): first forecast 743,011 B and lazy chunks 186,209 B under their limits.
  // The Meteogram (its card action, the Windgram | Sounding | Meteogram switch and wiring) adds 299 B to first forecast (743,310 B, limit +300 B to 743,400 B) and 84 B to first-forecast CSS; its chart, loaded on first use, took lazy chunks from 186,284 B to 193,612 B (+7,328 B, limit +7,370 B to 193,700 B) and lazy CSS from 13,947 B to 15,316 B (limit 14,500 B to 15,400 B).
  // The Meteogram over the whole run (ceiling columns, outlook ceilings from the model column, day stars) took lazy chunks from 193,612 B to 194,367 B (+755 B; CI reads 194,419 B), limit +800 B to 194,500 B.
  // Warming the wind heights next to the one on screen (instant altitude switches) took first forecast from 743,356 B to
  // 744,105 B (+749 B, limit 743,400 B to 744,200 B).
  // Every launch in view reading its gust from the map (#330 PR 1: the wait and refit in the eager site hazards, the read in a lazy chunk) took first forecast from 743,310 B to 744,170 B (+860 B, limit +850 B to 744,250 B) and lazy chunks from 193,612 B to 195,015 B (+1,403 B, limit +1,400 B to 195,100 B).
  // Its review fixes (the read's bookkeeping, coverage test and `av:launches` report moved into the lazy reader; gust chunks in their own cache) took first forecast to 743,993 B (−177 B, limit 744,080 B) and lazy chunks to 195,448 B (+433 B, limit 195,530 B).
  // Review 2 (gust reads at native cells, the gust cache in the app's cache clears, its timers trimmed) took first forecast to 744,004 B (+11 B, limit 744,090 B) and lazy chunks to 195,414 B (−34 B, limit 195,500 B).
  // Merged with the whole-run Meteogram (#344) and warmed wind heights (#343): first forecast 744,808 B (limit 744,900 B), lazy chunks 196,191 B (limit 196,350 B).
  // GFS outlook marks for stars changed since the previous run (#334 item 1: the rail's hook eager; the previous-run read, the comparison, the chip label and the Windgram banner lazy) took first forecast from 744,806 B to 744,951 B (+145 B, limit +150 B to 745,050 B) and lazy chunks from 195,405 B to 198,272 B (+2,867 B, limit +2,000 B to 198,350 B).
  // Its review fixes (the previous-run reader injected into the Windgram, and the comparison handed on with its stars, so `outlookShifts` lives in the GFS-only previous-stars chunk and no model loads either at startup; a marked chip opens where the rail read it; failed reads retried; weekday on an older day's cycle; a wider banner fit) took first forecast to 745,034 B (+83 B, limit unchanged at 745,050 B) and lazy chunks to 198,162 B (−110 B, limit −100 B to 198,250 B).
  // Merged with the brighter Meteogram (#351, lazy chunks 195,348 B to 196,182 B): first forecast 745,032 B under its limit, lazy chunks 198,996 B (limit 199,100 B).
  // The Meteogram's dew point, sea-level pressure and freezing level took lazy chunks from 198,996 B to 199,625 B (+629 B, limit +750 B to 199,750 B) and lazy CSS from 15,299 B to 15,409 B (limit 15,400 B to 15,500 B).
  // Its clouds capped at the model's cover and drawn as ribbons joining hour to hour took lazy chunks from 199,625 B to 200,843 B (+1,218 B, limit to 200,900 B).
  // A stored last fix, a background fix when location is already allowed, and one shared coarse request (instant locate) took first forecast from 745,030 B to 745,694 B (+664 B, limit +700 B to 745,750 B).
  // Its last known fix kept with no age limit, refreshed by a fresh network fix, with a `Last known location` toast when it goes uncorrected, took first forecast to 745,742 B (CI reads 745,756 B), limit +50 B to 745,800 B.
  // Windy and Meteoblue links on the point card's ⋯ (built with each render, so a first tap always has a link) took first
  // forecast from 745,742 B to 746,839 B (+1,097 B, limit +1,100 B to 746,900 B). A lazy builder saved 690 B there but
  // left the rows dead until its chunk loaded.
  // Google Maps (a pin on the point) beside them took first forecast to 746,889 B (+50 B, limit +50 B to 746,950 B).
  // Map terrain to zoom 13, with the pack zoom and terrain URL test the service worker shares (features/map/dem.ts), moved DEM constants into the first-forecast chunk: first forecast from 746,889 B to 747,097 B (+208 B, limit +200 B to 747,150 B) while lazy chunks fell by 200 B.
  // The CAPE map field and the rain field's storm bits (contracts' FIELD_ENCODINGS and precip storm constants) took first forecast to 747,387 B (limit +60 B to 747,420 B).
  // Budgets as CI builds (ci.yml env). With the airspace switch: first-forecast 747,935 B, lazy 202,767 B.
  // Offline-download audit fixes (B6), as CI builds on main 1515518: entry 69,438 B to 69,607 B (+169 B: discovery fetch, installed-app worker), first forecast 756,687 B to 757,101 B (+414 B: late-run chip, offline route), lazy 217,191 B to 217,515 B (+324 B).
  // Airspace on the Windgram and route profile: first forecast to 748,244 B (+309 B, limit +300 B to 748,300 B); lazy
  // chunks to 209,929 B (+7,162 B: the tile decoder @mapbox/vector-tile + pbf, the query and the chart lines; limit to 210,000 B); lazy CSS to 15,595 B (limit 15,650 B).
  // Route airspace named in the cursor readout instead of tags at rest took lazy chunks to 210,114 B (limit +150 B to 210,150 B).
  // Storm bolts on the rain layer and the CAPE Field in ⋯: first forecast 748,244 B to 750,561 B (+2,317 B, limit to 750,660 B); lazy chunks unchanged. Loading the bolt layer lazily saved 457 B there but added 1,309 B of lazy chunks.
  // The Cloud base Field in ⋯ (record, glyph, tier planes and their shader branch, readout chips, key marks, MSL-only switch) and its lazily loaded labelled lines and night note, as CI builds: entry to 69,511 B (+48 B, limit to 69,550 B), first forecast 750,561 B to 753,624 B (+3,063 B, limit to 753,700 B), lazy chunks 210,114 B to 212,615 B (+2,501 B, limit to 212,700 B). Left in, the lines added 1,370 B to the first forecast.
  // Model lightning as a yellow diamond and its key chip (RRFS): first forecast 753,624 B to 754,080 B (+456 B, limit to 754,160 B).
  // Route profile past a stalled leg (the still-air forecast under a veil, `Not reached` in the cursor) took lazy chunks to 212,788 B as CI builds (+173 B, limit +150 B to 212,850 B).
  // Storm levels in the point card, its hour text, the hazard readout and the storm chip on the map readout, as CI builds: entry 69,536 B to 69,347 B; first forecast
  // 754,080 B to 754,432 B (+352 B, limit to 754,500 B); the Meteogram's storm rule takes lazy chunks 212,797 B to 212,873 B (+76 B, limit to 212,950 B).
  // Storm hours in the Windgram (a bolt in the sky strip, its key entry, the OVC badge moving aside) and the Sounding (the same bolt in its
  // corner, its key row), as CI builds: lazy chunks 212,555 B to 213,146 B (+591 B, limit to 213,200 B), lazy CSS 15,585 B to 15,632 B under
  // its unchanged limit; first forecast 754,435 B to 754,427 B. Importing the map's bolt outline into the Windgram instead of copying it added 123 B to the first forecast.
  // Airspace names wrapping over lines under the inspection tile, as CI builds: lazy chunks 213,146 B to 213,388 B (+242 B, limit to 213,450 B).
  // Storm-level read on launch marks and the route's storm flag (#387), landing beside the airspace switch (#389), as CI builds: first forecast 754,487 B to 754,582 B (+95 B).
  // The point card's airspace box (class badge, ceiling over floor), as CI builds on main 72f4f35: first forecast 754,582 B to
  // 754,889 B (+307 B, limit to 754,950 B); lazy chunks 213,404 B to 214,309 B (+905 B: the zone choice and flight levels in their own module,
  // limit to 214,400 B).
  // Headroom for the audit fix batches (John, 13 Dec): first forecast limit 760,000 B (+5,111 B over 754,889 B) and lazy chunks 217,000 B (+2,691 B over 214,309 B). Each PR still states its own measured delta here.
  // Route planner audit fixes (PR #392), as CI builds on main 10d8867: first forecast +26 B (754,915 B), lazy chunks +786 B (215,095 B):
  // leg-span winds, mid-leg samples, the hour chip rule and the stand-in departure.
  // Sky overlays marked when they have no data for the view (rain/cloud toggle hatch, isobars and zoomed-out airspace idle rows, the status rule), as CI builds
  // on main aa837a9: first forecast +386 B (755,301 B), lazy chunks +44 B (215,139 B).
  // API, ops and security audit fixes (PR #394: Auto's shared catalog request, 429 as a transient wind read), as built locally on main f73e4f7: entry +10 B, first forecast +30 B (754,840 B), lazy chunks +13 B (212,688 B).
  // Windgram/Sounding/Meteogram audit fixes (B2, #390), local build against main: first forecast -2 B, lazy +245 B.
  // Ground wind in links, the near-me list re-ranked by a fresh fix and the search's index-failure Retry beside tile matches, as CI builds
  // on main 10d8867: first forecast 754,889 B to 754,950 B (+61 B).
  // Start-up and network resilience (no-WebGL alert, boot error Reload, deploy reload, GPU context reload, plain network errors and
  // retry, boot bar), as CI builds on main 7c0d778 (before #393): first forecast 755,297 B to 756,203 B (+906 B), entry JS 69,379 B to 69,428 B
  // (+49 B), entry CSS 12,550 B to 12,632 B (+82 B).
  // Route airspace found where the line clips a zone between two reads (exact crossing test, lazy airspace-query), as CI builds on main f73e4f7:
  // lazy chunks +742 B (215,881 B); first forecast unchanged.
  // Stars v7 (the bolt and gust taper in the star caveat, the v6 legacy descriptor the contracts barrel carries), as CI builds on main 3b321b2: first forecast 754,889 B to 755,185 B (+296 B).
  // The dial as a hazard from the launch mark's off tests (ground wind, launch gust) and the worse of wind and gust below them, gusts rounded up, as CI builds on
  // main 79373dd: first forecast 756,258 B to 756,356 B (+98 B).
  // The route's airspace as shaded boxes, one stepped limit line and the box under the cursor, as CI builds on main 79373dd:
  // first forecast -4 B (756,254 B), lazy chunks +1,006 B (216,148 B to 217,154 B, limit to 217,200 B); lazy CSS +42 B (15,660 B, limit to 15,700 B).
  // Headroom for the audit fix batches: entry limit 71,400 B (+1,969 B over 69,431 B on main c5a5778; #397 left it at 69,550 B) and lazy
  // chunks 221,400 B (main df7483d 217,154 B; B9's first-visit table and About add about 2.2 KB in #402). Each PR still states its own measured delta here.
  // Launch polish B9 (#402: first visit by zone and hour, About in ⋯, model credits, locale units), as CI builds on main a9efda7: entry 69,428 B to 69,497 B (+69 B);
  // first forecast 756,656 B to 757,852 B (+1,196 B); lazy chunks 217,165 B to 219,325 B (+2,160 B: the first-visit table and About load only when used); entry CSS +174 B.
  // WRF run label by its forcing (parent) run (runCycle in @av/client), measured locally on main 8454aff: entry 69,673 B to 69,738 B (+65 B);
  // first forecast 757,813 B to 757,954 B (+141 B); lazy chunks and CSS unchanged (within 15 B).
  // Route and airspace follow-ups (#398/#405: terrain envelope, rough arrival and retry, unknown airspace on the route, card and map, sky retry,
  // rain edge smoothing), as CI builds on main 8454aff: entry 69,678 B to 69,675 B (−3 B); first forecast 758,275 B to 758,783 B (+508 B: the
  // retry hook, the Airspace row's failed-tile notice, sky retry, rain smoothing); lazy chunks 220,049 B to 222,417 B (+2,368 B: route terrain
  // walk, failed-read state, unknown airspace); lazy CSS 15,661 B to 15,690 B (+29 B). Merged with main 286fb6b: entry 69,776 B, first forecast
  // 758,928 B, lazy 222,492 B, lazy CSS 15,700 B; limits lazy 222,800 B and lazy CSS 15,800 B (the old ones would leave under 10 B).
  // Soarable coastal ridges (#332: the rule, the ring layer, `rf` decoding) took first forecast, as CI builds, from 759,679 B to 760,107 B (+428 B, limit to 760,150 B).
  plugins: [preact(), preloadFirstForecast(), apiPreconnect(apiBase(mode)), contentSecurityPolicy(apiBase(mode)), browserBundleBudget({ entry: 71_400, firstForecast: 760_150, lazy: 222_800, worker: { file: MAPLIBRE_WORKER, limit: 148_000 }, firstForecastModules: FIRST_FORECAST_MODULES, auxiliaryEntries: /\/windgram-fixtures\.html$/, css: { entry: 13_000, firstForecast: 760_150, lazy: 15_800 } }), {
    name: 'emit-notices',
    apply: 'build',
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'MapLibre-LICENSE.txt', source: await readFile(join(require.resolve('maplibre-gl/package.json'), '..', 'LICENSE.txt')) });
      this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY_NOTICES.txt', source: await readFile(new URL('../../THIRD_PARTY_NOTICES.txt', import.meta.url)) });
    }
  }, serviceWorker()],
  build: {
    minify: 'terser',
    // The browser floor in README.md; CSS is lowered to it too.
    target: BROWSER_FLOOR,
    cssTarget: BROWSER_FLOOR,
    sourcemap: true,
    outDir: 'dist',
    rollupOptions: { input: ['index.html', 'windgram-fixtures.html'].map(page => fileURLToPath(new URL(page, import.meta.url))) }
  }
}));
