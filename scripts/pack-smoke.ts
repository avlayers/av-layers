// Service worker smoke check against a production build of the preview on the synthetic fixture.
// Usage: node --import tsx scripts/pack-smoke.ts [--chrome /path/to/chrome] [--group shell|area]
// Checks: the route planner opens; a Wi-Fi tab without a pack registers the worker after its first forecast and comes under its control within 30 s, opens on its
// shell across a deploy without a reload, and runs the deploy on the next fresh open or reload; a framed area downloads, basemap included, and draws with the network cut;
// offline, terrain finer than it holds reads as missing, a saved launch inside it opens its point card and Windgram, and a route inside it downloads as .xctsk with the held ground heights; and
// `/sw-off.json` deletes what is stored and stops a saved launch from downloading. The basemap, font and terrain hosts are
// answered here, so a run asks nothing of them; terrain reads `GROUND_M` everywhere. Warm reload times with and without a pack, and a
// browser tab's open times before and after a deploy, are printed, not judged.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type BrowserContext, type Page, type Route } from 'playwright';
import { DEM_PACK_ZOOM, DEM_TILES, isTerrain } from '@av/packs/sources';
import { groundPixels } from '../apps/preview/src/features/route/route-ground.js';
import { encodeRoute } from '@av/client/route/model';
import { prepareFixtureData, startFixtureStack } from './fixture-stack.js';
import { checkLaunchLargeText, checkLaunches, touchDrag } from './launch-smoke.js';

const stage = (label: string) => console.log(`Packs +${(performance.now() / 1000).toFixed(1)} s ${label}`);
const { values } = parseArgs({ options: { chrome: { type: 'string' }, group: { type: 'string' } } });
if (values.group !== undefined && values.group !== 'shell' && values.group !== 'area') throw new Error('Expected --group shell or --group area');
const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
const check = (name: string, ok: boolean, detail?: string) => { checks.push({ name, ok, ...(detail ? { detail } : {}) }); };

const presented = (page: Page) => page.waitForFunction(() => performance.getEntriesByName('av:presented').length > 0, undefined, { timeout: 60_000 });
async function waitForUpdate(page: Page, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (!await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting)) {
    if (Date.now() >= deadline) throw new Error('No waiting worker after deploy');
    await page.waitForTimeout(250);
  }
}
async function checkReload(page: Page, name: string, selector: string) {
  await page.addInitScript(() => {
    navigator.serviceWorker.addEventListener('controllerchange', () => performance.mark('smoke:takeover'));
    ServiceWorker.prototype.postMessage = new Proxy(ServiceWorker.prototype.postMessage, {
      apply(post, worker, args) {
        if (args[0] === 'skip-waiting') performance.mark('smoke:activate');
        return Reflect.apply(post, worker, args);
      }
    });
  });
  const snapshot = () => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return {
      shell: document.body?.dataset.deploy ?? (document.body?.hasAttribute('data-updated') ? 'updated' : 'original'),
      waiting: registration?.waiting?.state ?? null,
      active: registration?.active?.state ?? null,
      controller: navigator.serviceWorker.controller?.state ?? null,
      visibility: document.visibilityState,
      activateMs: performance.getEntriesByName('smoke:activate')[0]?.startTime ?? null,
      takeoverMs: performance.getEntriesByName('smoke:takeover')[0]?.startTime ?? null
    };
  });
  const before = await snapshot();
  try {
    if (!before.waiting) throw new Error('No waiting worker');
    await page.reload({ waitUntil: 'commit' });
    await page.locator(selector).waitFor({ state: 'attached', timeout: 15_000 });
    check(name, true);
  } catch (cause) {
    const after = await snapshot().catch(() => null);
    throw new Error(`${name}: ${JSON.stringify({ selector, before, after })}`, { cause });
  }
}

const controlled = (page: Page) => page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 30_000 });

const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
/** Ground height of every terrain tile served here, m. */
const GROUND_M = 1500;
/** A lossless WebP Terrarium tile at `GROUND_M` (1500 m) everywhere, as the terrain host sends. */
const TERRAIN = Buffer.from('UklGRi4AAABXRUJQVlA4TCEAAAAv/8F/AAdQ7hZG/wMCgWR/7xmK6H/Gf/7zn//85z//+T8A', 'base64');
/** Stands in for the basemap, font and terrain hosts. */
async function stubHosts(context: BrowserContext, own: readonly string[]): Promise<void> {
  await context.route(url => !own.some(origin => url.href.startsWith(origin)), route => {
    const url = new URL(route.request().url()), headers = { 'access-control-allow-origin': '*' };
    if (isTerrain(url.href)) return route.fulfill({ headers, contentType: 'image/webp', body: TERRAIN });
    if (url.pathname === '/planet') return route.fulfill({ headers, json: { tilejson: '3.0.0', tiles: [`${url.origin}/planet/20260101_000000_pt/{z}/{x}/{y}.pbf`], minzoom: 0, maxzoom: 14, vector_layers: [] } });
    if (url.pathname.endsWith('.json')) return route.fulfill({ headers, json: {} });
    if (url.pathname.endsWith('.png')) return route.fulfill({ headers, contentType: 'image/png', body: DOT });
    return route.fulfill({ headers, contentType: 'application/x-protobuf', body: Buffer.alloc(0) });
  });
}

// Two consecutive daylight hours on each of two days in Jalisco (UTC−6).
const start = (17 + 24 - new Date().getUTCHours()) % 24 || 24;
const data = await prepareFixtureData({ frameHours: [start, start + 1, start + 24, start + 25] });
stage('fixture seeded');
const stack = await startFixtureStack(data, undefined, true, false);
stage('production build ready');
const args = process.platform === 'linux' ? ['--no-sandbox'] : undefined;
if (args && process.env.LIBGL_ALWAYS_SOFTWARE === '1') args.push('--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist');
// Playwright's Chromium, else installed Chrome, as `smoke:wind` does.
const browser = values.chrome ? await chromium.launch({ executablePath: values.chrome, args })
  : await chromium.launch({ args }).catch(() => chromium.launch({ channel: 'chrome', args }));
/** A launch inside the framed area, and a route beside it. */
const LAUNCH = { name: 'Launch', lat: 40, lon: -100 }, ROUTE = encodeRoute([{ lat: 40, lon: -100 }, { lat: 40.03, lon: -99.97 }]);
// Frame the launch and both route points without downloading the surrounding region.
const VIEW = 'lat=40&lon=-100&z=10.5';
const AREA_SIZE = { width: 800, height: 540 };
// Center of z12 tile (910, 1550) inside held z10 tile (227, 387) covering LAUNCH:
// At z=14.9 the 2.5× footprint fits in that tile. A small viewport keeps the same z12 parent on software GL.
const TERRAIN_SIZE = { width: 320, height: 400 };
const TERRAIN_3D_LON = (910.5 / 4096) * 360 - 180;
const TERRAIN_3D_LAT = Math.atan(Math.sinh(Math.PI * (1 - (2 * 1550.5) / 4096))) * 180 / Math.PI;
const TERRAIN_3D_VIEW = `lat=${TERRAIN_3D_LAT.toFixed(5)}&lon=${TERRAIN_3D_LON.toFixed(5)}&z=14.9&field=0&clouds=0&rain=0`;
/** Deterministic North American timezone so bare opens land inside OFFLINE_PRODUCT.bounds on any host. */
const TZ = 'America/Denver';

const DEM_ORIGIN = DEM_TILES[0]!.slice(0, DEM_TILES[0]!.indexOf('{'));

/** Waits until no new terrain resource entry arrives for `quietMs`, bounded by `maxMs`. */
async function waitDemQuiet(page: Page, quietMs = 500, maxMs = 5_000): Promise<void> {
  const deadline = Date.now() + maxMs;
  const count = () => page.evaluate(prefix =>
    performance.getEntriesByType('resource').filter(entry => entry.name.startsWith(prefix)).length,
    DEM_ORIGIN
  );
  let last = await count(), stableAt = Date.now();
  while (Date.now() < deadline) {
    await page.waitForTimeout(150);
    const next = await count();
    if (next !== last) { last = next; stableAt = Date.now(); }
    else if (Date.now() - stableAt >= quietMs) return;
  }
}

/** Raises 3D terrain via `#terrain-toggle`, confirms it stays raised without `"3D unavailable"`, then returns to 2D. */
async function check3DTerrainRaised(page: Page, beforeClick?: () => void): Promise<{ ok: boolean; z12Requested: boolean; detail: string }> {
  const toggle = page.locator('#terrain-toggle');
  await toggle.waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#terrain-toggle')?.disabled, undefined, { timeout: 15_000 });
  // Wait for the 2D relief to fall back before attributing new requests to the 3D mesh.
  await page.waitForFunction(url => performance.getEntriesByName(url).length > 0, `${DEM_ORIGIN}10/227/387.webp`, { timeout: 30_000 });
  await waitDemQuiet(page);
  beforeClick?.();
  await page.evaluate(`(() => {
    performance.clearResourceTimings();
    const t0 = performance.now();
    const log = [];
    window.__terrain3dLog = log;
    const record = () => {
      const btn = document.querySelector('#terrain-toggle');
      const hint = document.querySelector('#shortcut-hint');
      const entry = '+' + Math.round(performance.now() - t0) + 'ms p=' + btn?.getAttribute('aria-pressed') + ' b=' + btn?.getAttribute('aria-busy') + ' h=' + (hint && !hint.hidden ? hint.textContent?.trim() : '');
      if (log[log.length - 1] !== entry) log.push(entry);
    };
    const obs = new MutationObserver(record);
    const btn = document.querySelector('#terrain-toggle');
    const hint = document.querySelector('#shortcut-hint');
    if (btn) obs.observe(btn, { attributes: true, childList: true, characterData: true, subtree: true });
    if (hint) obs.observe(hint, { attributes: true, childList: true, characterData: true, subtree: true });
    window.__terrain3dStop = () => obs.disconnect();
    record();
  })()`);
  await toggle.click();
  const raised = await page.locator('#terrain-toggle[aria-pressed="true"]:not([aria-busy])')
    .waitFor({ timeout: 30_000 }).then(() => true, () => false);
  // Stay past post-raise idle/moveend checks so a late failure still flattens the mesh.
  await page.waitForTimeout(1_500);
  const state = await page.evaluate(() => {
    const win = window as unknown as { __terrain3dLog?: string[]; __terrain3dStop?: () => void };
    win.__terrain3dStop?.();
    const btn = document.querySelector<HTMLButtonElement>('#terrain-toggle');
    const hint = document.querySelector<HTMLElement>('#shortcut-hint');
    const trace = win.__terrain3dLog ?? [];
    const state = {
      z12Requested: performance.getEntriesByType('resource').some(entry => entry.name.endsWith('/12/910/1550.webp')),
      pressed: btn?.getAttribute('aria-pressed') ?? null,
      busy: btn?.getAttribute('aria-busy') ?? null,
      label: btn?.textContent?.trim() ?? '',
      hint: hint && !hint.hidden ? hint.textContent?.trim() ?? '' : '',
      sawUnavailable: trace.some(entry => entry.includes('3D unavailable')),
      trace
    };
    // Capture the raised view before flattening it. Cleanup needn't wait on another animated GL frame.
    if (state.pressed === 'true') btn?.click();
    return { ...state, flat: btn?.getAttribute('aria-pressed') === 'false' };
  });
  const ok = raised && state.flat && state.pressed === 'true' && state.busy === null && !state.hint.includes('3D unavailable') && !state.sawUnavailable;
  return { ok, z12Requested: state.z12Requested, detail: JSON.stringify(state) };
}

/** Switches to a field in the Layers sheet offline and verifies non-empty rendered state and hover readout. */
async function checkOfflineField(page: Page, field: string, label: string, pattern: RegExp): Promise<{ ok: boolean; detail: string }> {
  await page.locator('#layers-open').click();
  const tile = page.locator(`#layers-sheet button.layers-tile[data-field="${field}"]`);
  await tile.waitFor({ state: 'visible', timeout: 10_000 });
  const elsewhere = await tile.getAttribute('data-elsewhere');
  await tile.click();
  await page.locator('#layers-sheet').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
  await page.waitForFunction(
    expected => {
      const btn = document.querySelector('#layers-open');
      const status = document.querySelector('#frame-status');
      const text = status?.textContent ?? '';
      return btn?.getAttribute('aria-pressed') === 'true'
        && (btn.getAttribute('aria-label') ?? '').includes(expected)
        && status?.getAttribute('data-quality') !== 'none'
        && !/Loading|unavailable|No forecast shown/i.test(text);
    },
    label,
    { timeout: 20_000 }
  ).catch(() => {});
  const x = AREA_SIZE.width / 2, y = AREA_SIZE.height / 2;
  await page.mouse.move(x - 20, y - 20);
  await page.mouse.move(x, y);
  const readoutMatched = await page.waitForFunction(
    source => {
      const el = document.querySelector<HTMLElement>('.map-readout:not([hidden]) .sh-hover-field');
      return !!el && new RegExp(source).test(el.textContent?.trim() ?? '');
    },
    pattern.source,
    { timeout: 10_000 }
  ).then(() => true, () => false);
  const snapshot = await page.evaluate(() => ({
    buttonLabel: document.querySelector('#layers-open')?.getAttribute('aria-label') ?? '',
    quality: document.querySelector('#frame-status')?.getAttribute('data-quality') ?? '',
    frameStatus: document.querySelector('#frame-status')?.textContent?.trim() ?? '',
    tileError: (() => { const el = document.querySelector<HTMLElement>('#tile-error'); return el && !el.hidden ? el.textContent?.trim() ?? '' : ''; })(),
    readout: document.querySelector<HTMLElement>('.map-readout:not([hidden]) .sh-hover-field')?.textContent?.trim() ?? ''
  }));
  const ok = elsewhere === null
    && snapshot.buttonLabel.includes(label)
    && snapshot.quality !== 'none'
    && !/Loading|unavailable|No forecast shown/i.test(snapshot.frameStatus)
    && snapshot.tileError === ''
    && readoutMatched;
  return { ok, detail: JSON.stringify(snapshot) };
}

/** The turnpoint heights of the route's .xctsk download, opened at `url`. */
async function xctskHeights(page: Page, url: string): Promise<number[]> {
  await page.goto(url);
  await presented(page);
  await page.locator('[data-route]').waitFor({ timeout: 15_000 });
  await page.locator('summary[aria-label="Download or share"]').click();
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), page.locator('button[title="Download .xctsk"]').click()]);
  const task = JSON.parse(await readFile(await file.path(), 'utf8')) as { turnpoints: Array<{ waypoint: { altSmoothed: number } }> };
  return task.turnpoints.map(point => point.waypoint.altSmoothed);
}

const median = (times: number[]) => Math.round(times.sort((a, b) => a - b)[Math.floor(times.length / 2)]!);
const presentedAt = (page: Page) => page.evaluate(() => performance.getEntriesByName('av:presented')[0]!.startTime);
/** The shell's sha256 prefix, as the worker's precache list revisions it (vite.config.ts). */
const revision = (html: string) => createHash('sha256').update(html).digest('hex').slice(0, 16);

/** Warm reload to first forecast. A split smoke needs one reload, a local benchmark takes the median of three. */
async function warmPresented(page: Page): Promise<number> {
  const times: number[] = [];
  const samples = values.group ? 1 : 3;
  for (let run = 0; run < samples; run++) {
    await page.reload({ waitUntil: 'commit' });
    await presented(page);
    times.push(await presentedAt(page));
  }
  return median(times);
}

const index = join(stack.outDir!, 'index.html'), sw = join(stack.outDir!, 'sw.js');
const shipped = { index: await readFile(index, 'utf8'), sw: await readFile(sw, 'utf8') };
const publishShell = async (html: string) => {
  await writeFile(index, html);
  await writeFile(sw, shipped.sw.replace(revision(shipped.index), revision(html)));
};

const terrainUrl = (url: URL) => isTerrain(url.href);
async function checkHeldOnline(page: Page) {
  const context = page.context();
  const online = await xctskHeights(page, `${stack.baseUrl}/?${VIEW}&route=${ROUTE}`);
  check('a route downloads with its ground heights', online.length === 2 && online.every(height => height === GROUND_M), JSON.stringify(online));

  // Degraded online 3D terrain (1-bar / z11+ 404): firstParent >= 11 requests z12, hits 404, recovers cleanly via z10.
  const highDemZooms: number[] = [];
  const degradedTerrain = (route: Route) => {
    const match = /\/(\d+)\/\d+\/\d+\.webp$/.exec(route.request().url());
    const z = match ? Number(match[1]) : 0;
    const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
    if (z >= 11) {
      highDemZooms.push(z);
      return route.fulfill({ status: 404, headers, body: '' });
    }
    return route.fulfill({ headers, contentType: 'image/webp', body: TERRAIN });
  };
  await context.route(terrainUrl, degradedTerrain);
  try {
    await page.setViewportSize(TERRAIN_SIZE);
    await page.goto(`${stack.baseUrl}/?${TERRAIN_3D_VIEW}`);
    // Warm this page's WebGL2 terrain shaders and cpu-lift-host module once (flat() removes MESH completely)
    // so cold SwiftShader shader compilation on CPU-only CI runners does not trip terrain-view's 5 s prepare timer.
    const warmTerrain = page.locator('#terrain-toggle');
    await warmTerrain.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#terrain-toggle')?.disabled, undefined, { timeout: 15_000 });
    await warmTerrain.click();
    await page.waitForFunction(() => document.querySelector('#terrain-toggle')?.getAttribute('aria-busy') !== 'true', undefined, { timeout: 20_000 }).catch(() => {});
    if (await warmTerrain.getAttribute('aria-pressed') === 'true') {
      await warmTerrain.click();
      await page.locator('#terrain-toggle[aria-pressed="false"]').waitFor({ timeout: 10_000 }).catch(() => {});
    }
    stage('3D shaders warmed');
    const degraded3d = await check3DTerrainRaised(page, () => { highDemZooms.length = 0; });
    const hitZ12First = highDemZooms[0] === 12 && degraded3d.z12Requested;
    check('3D terrain stays raised online when z11+ DEM returns 404 (firstParent >= 11)', degraded3d.ok && hitZ12First, `z11+=[${highDemZooms.join(',')}] ${degraded3d.detail}`);
  } finally {
    await context.unroute(terrainUrl, degradedTerrain);
  }

  stage('degraded terrain');
}

async function checkShell() {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const context = await browser.newContext({ viewport, hasTouch: viewport.width === 390, serviceWorkers: 'block' });
    await stubHosts(context, [stack.baseUrl, stack.apiUrl]);
    await checkLaunches(await context.newPage(), stack.baseUrl);
    await context.close();
  }
  for (const viewport of [{ width: 317, height: 508 }, { width: 206, height: 330 }, { width: 360, height: 561 }]) {
    const context = await browser.newContext({ viewport, hasTouch: true, serviceWorkers: 'block' });
    await stubHosts(context, [stack.baseUrl, stack.apiUrl]);
    await checkLaunchLargeText(await context.newPage(), `${stack.baseUrl}/launches/@20.50000,-105.40000?model=gfs`);
    await context.close();
  }

  stage('launch layouts and gestures');
  const plain = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: TZ, serviceWorkers: 'block' });
  await stubHosts(plain, [stack.baseUrl, stack.apiUrl]);
  const plainPage = await plain.newPage();
  await plainPage.goto(stack.baseUrl);
  await presented(plainPage);
  console.log(`warm reload to first forecast: ${await warmPresented(plainPage)} ms without a worker`);
  // The planner's code loads on first use, and a failure there shows only as a hint.
  await plainPage.locator('#route-button').click();
  check('the route planner opens', await plainPage.waitForSelector('[data-route]', { timeout: 15_000 }).then(() => true, () => false));
  await plain.close();

  stage('warm reloads without worker');
  const launches = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await stubHosts(launches, [stack.baseUrl, stack.apiUrl]);
  const standalone = await launches.newPage();
  await launches.route('**/sites/*/index.json', route => route.fulfill({ json: {
    pge: { name: ['Fixture Hill'], lat: [4_000_000], lon: [-10_000_000] }
  } }));
  const savedUrl = `${stack.baseUrl}/launches/fixture-hill?model=gfs`;
  await standalone.addInitScript(() => localStorage.setItem('av.packs.network', 'manual'));
  await standalone.goto(savedUrl);
  await standalone.getByRole('button', { name: 'Save place', exact: true }).click();
  await standalone.getByRole('button', { name: 'Download', exact: true }).click();
  await controlled(standalone);
  await standalone.getByText('Offline ✓').waitFor({ timeout: 120_000 });
  const cdp = await launches.newCDPSession(standalone);
  await cdp.send('Network.clearBrowserCache');
  await standalone.close();
  await launches.unroute('**/sites/*/index.json');
  await launches.setOffline(true);
  const cold = await launches.newPage();
  await cold.goto(savedUrl);
  await cold.locator('.launch-wg-panel .sky-days').first().waitFor({ timeout: 30_000 });
  check('a standalone saved launch reopens its Windgram offline', await cold.locator('h1').textContent() === 'Fixture Hill');
  await cold.getByText('Offline ✓').waitFor();
  const unknown = await launches.newPage();
  await unknown.goto(`${stack.baseUrl}/launches/missing-hill`);
  await unknown.locator('.launch-missing').waitFor();
  check('an unknown offline launch offers saved places', await unknown.getByRole('link', { name: 'Fixture Hill' }).isVisible());
  await unknown.close();
  const removed = await cold.evaluate(async () => {
    const css = document.querySelector<HTMLMetaElement>('meta[name="launch-assets"]')!.content.split(' ').find(path => path.endsWith('.css'))!;
    for (const name of await caches.keys()) {
      if (await (await caches.open(name)).delete(css)) {
        window.dispatchEvent(new Event('focus'));
        return true;
      }
    }
    return false;
  });
  await cold.getByRole('button', { name: 'Download', exact: true }).waitFor();
  check('evicting a launch stylesheet clears Offline', removed);
  await launches.close();

  stage('standalone launch offline and evicted');
  // An iPhone-profile first visit (no navigator.connection): registers no worker and downloads no lazy precache.
  const iphone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: TZ, hasTouch: true, isMobile: true });
  await stubHosts(iphone, [stack.baseUrl, stack.apiUrl]);
  await iphone.addInitScript('Object.defineProperty(navigator, "connection", { configurable: true, value: undefined });');
  const iphoneRequests: string[] = [];
  const iphonePage = await iphone.newPage();
  iphonePage.on('request', request => iphoneRequests.push(new URL(request.url()).pathname));
  await iphonePage.goto(stack.baseUrl);
  await presented(iphonePage);
  await iphonePage.waitForTimeout(1_000);
  const iphoneState = await iphonePage.evaluate(async () => ({
    registrations: (await navigator.serviceWorker.getRegistrations()).length,
    caches: await caches.keys()
  }));
  check('an iPhone-profile first visit downloads no lazy precache',
    !iphoneRequests.includes('/sw.js') && iphoneState.registrations === 0 && iphoneState.caches.length === 0,
    JSON.stringify({ sw: iphoneRequests.includes('/sw.js'), ...iphoneState }));
  await iphonePage.goto(`${stack.baseUrl}/?${VIEW}&site=${LAUNCH.lat},${LAUNCH.lon}&t=${data.frames[0]!.validTime}`);
  // The lower wind line sits just above the Windgram button's padded target.
  const graph = iphonePage.locator('.point-ambient');
  const aim = await graph.evaluate(el => ({ x: el.clientWidth * 0.75, y: el.clientHeight - 3 }));
  await graph.tap({ position: aim });
  const ribbon = iphonePage.locator('.pw-track');
  await ribbon.locator('.pw-hr').nth(1).waitFor();
  check('tapping the wind preview opens day wind at the selected hour', await ribbon.getAttribute('aria-valuenow') === '0');
  // Start on a nested hour label. The first movement stays inside it, before crossing into the second hour.
  const [first, second] = await ribbon.locator('.pw-hr').evaluateAll(hours => hours.map(hour => {
    const r = hour.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }));
  await touchDrag(await iphone.newCDPSession(iphonePage), first!.x, first!.y, second!.x, second!.y);
  const moved = await iphonePage.locator('.pw-track[aria-valuenow="1"]').waitFor({ timeout: 5_000 }).then(() => true, () => false);
  check('one continuous touch scrubs between wind hours', moved);
  await iphone.close();

  stage('iPhone scrub');
  // A browser tab without a pack on Wi-Fi. Each open is a new page after the last one closed, as a pilot's morning open is.
  const tab = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: TZ });
  await stubHosts(tab, [stack.baseUrl, stack.apiUrl]);
  await tab.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { type: 'wifi' } });
    const container = navigator.serviceWorker, register = container.register.bind(container);
    container.register = (...args) => { performance.mark('smoke:register'); return register(...args); };
    container.addEventListener('controllerchange', () => performance.mark('smoke:control'), { once: true });
  });
  let loads = 0, tabPage = await tab.newPage();
  const open = async (between?: () => Promise<void>) => {
    await tabPage.close();
    await between?.();
    tabPage = await tab.newPage();
    tabPage.on('load', () => { loads++; });
    await tabPage.goto(stack.baseUrl);
    await presented(tabPage);
    return presentedAt(tabPage);
  };
  await open();
  const taken = await controlled(tabPage).then(() => true, () => false);
  // The app registers after its first Field picture, coarse or detail, or its first wind draw; each follows its upload.
  // `av:presented` waits for Field detail, so it can land after a correct registration.
  const marks = await tabPage.evaluate(() => {
    const entries = performance.getEntriesByType('mark') as PerformanceMark[];
    const field = entries.find(entry => entry.name === 'av:requested')?.detail?.layer;
    const [register, picture, presented, control] = [
      entries.find(entry => entry.name === 'smoke:register'),
      entries.find(entry => entry.name === 'av:uploaded' && (entry.detail?.layer === field || entry.detail?.layer === 'wind')),
      entries.find(entry => entry.name === 'av:presented'),
      entries.find(entry => entry.name === 'smoke:control')
    ].map(entry => entry ? Math.round(entry.startTime) : null);
    return { register: register ?? null, picture: picture ?? null, presented: presented ?? null, control: control ?? null };
  });
  const { register, picture, control } = marks;
  check('a browser tab without a pack registers the worker after its first forecast', register !== null && picture !== null && register >= picture, JSON.stringify(marks));
  check('a browser tab without a pack takes control within 30 s of presenting its first forecast', taken,
    taken && register !== null && control !== null ? `${control - register} ms after registering` : JSON.stringify(marks));
  const warm = await open();
  loads = 0;
  // Publish between visits so the old tab cannot announce the update.
  const [nextWorker, deployed] = await Promise.all([
    tab.waitForEvent('serviceworker', { timeout: 120_000 }),
    open(() => publishShell(shipped.index.replace('<body>', '<body data-deploy="new">')))
  ]);
  // Chrome can hold the first update check behind installation.
  await waitForUpdate(tabPage, 120_000);
  // Observe beyond the 3 s takeover window. An ordinary tab must keep its original shell throughout.
  await tabPage.waitForTimeout(4_000);
  check('an open after a deploy keeps the old shell without a reload', loads === 1 && await tabPage.evaluate(async () =>
    !document.body.hasAttribute('data-deploy') && !!(await navigator.serviceWorker.getRegistration())?.waiting));
  // Closing the last client lets Chrome activate the waiting worker asynchronously.
  await open(() => nextWorker.evaluate(async () => {
    const { registration } = self as unknown as { registration: ServiceWorkerRegistration };
    const worker = registration.waiting ?? registration.active;
    if (!worker) throw new Error('Lost the new worker after closing the old tab');
    if (worker.state !== 'activated') await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Waiting worker never activated')), 15_000);
      worker.addEventListener('statechange', () => {
        if (worker.state === 'activated') { clearTimeout(timeout); resolve(); }
      });
    });
  }));
  check('the next fresh open runs the deploy', await tabPage.locator('body[data-deploy="new"]').count() === 1);
  await open(() => publishShell(shipped.index.replace('<body>', '<body data-deploy="reload">')));
  await waitForUpdate(tabPage);
  await checkReload(tabPage, 'a reload runs a waiting deploy', 'body[data-deploy="reload"]');
  console.log(`browser tab open to first forecast: ${Math.round(warm)} ms warm, ${Math.round(deployed)} ms after a deploy`);
  stage('worker updates');
  await tab.close();
  await writeFile(index, shipped.index);
  await writeFile(sw, shipped.sw);
}

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // `vite preview` serves the deploy's Content-Security-Policy (vite.config.ts): a read the page itself makes and the policy
  // blocks fails the smoke. Chromium reports none from workers or the service worker, so a host they alone reach needs a page read too.
  page.on('console', message => { if (message.text().includes('Content Security Policy')) errors.push(message.text()); });
  if (process.env.SMOKE_DEBUG) page.on('requestfailed', request => console.log('failed:', request.url(), request.failure()?.errorText));
  return errors;
}

async function checkArea() {
  const context = await browser.newContext({ viewport: AREA_SIZE, timezoneId: TZ });
  await stubHosts(context, [stack.baseUrl, stack.apiUrl]);
  const page = await context.newPage();
  const errors = watchErrors(page);
  await page.addInitScript(() => performance.setResourceTimingBufferSize(4000));
  await page.goto(`${stack.baseUrl}/?${VIEW}`);
  await presented(page);
  check('a visit without packs loads no pack code', await page.evaluate(() => !document.querySelector('link[href*="pack-panel"]')));

  // Download the area in view, then draw a forecast from the device with the network cut.
  await page.locator('#settings-open').click();
  await page.locator('#packs-button').click();
  const download = page.locator('.packs-download');
  await download.waitFor({ timeout: 15_000 });
  await page.locator('.packs-size:not(:empty)').waitFor({ timeout: 20_000 }).catch(() => {});
  const size = await page.locator('.packs-size').textContent();
  await download.click();
  check('the press closes the panel and marks the area on the map', await page.locator('.packs-mark').waitFor({ timeout: 5_000 }).then(() => true, () => false) && await page.evaluate(() => !document.querySelector('.packs-sheet')));
  check('the first download starts the worker', await controlled(page).then(() => true, () => false));
  const packs = () => page.evaluate(async () => {
    const open = indexedDB.open('av-packs');
    const db = await new Promise<IDBDatabase>((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
    const all = await new Promise<Array<{ builds: Array<{ held: boolean }> }>>(resolve => { const request = db.transaction('packs').objectStore('packs').getAll(); request.onsuccess = () => resolve(request.result); });
    db.close();
    return all;
  });
  let stored = false;
  for (const deadline = Date.now() + 120_000; !stored && Date.now() < deadline; await page.waitForTimeout(500)) {
    const held = await packs();
    stored = held.length === 1 && held[0]!.builds.length > 0 && held[0]!.builds.every(build => build.held) && await page.locator('.packs-mark[data-status="whole"]').count() === 1;
  }
  if (process.env.SMOKE_DEBUG) console.log('packs:', JSON.stringify(await packs()), await page.evaluate(() => caches.keys()));
  check('a framed area downloads', stored, `estimate ${size}`);
  const assetCache = 'av-assets-v1';
  const assets = await page.evaluate(async name => (await (await caches.open(name)).keys()).map(request => request.url), assetCache);
  check('the basemap downloads with it', assets.some(url => url.endsWith('/planet')) && assets.some(url => /\/13\/\d+\/\d+\.pbf$/.test(url)) && assets.some(isTerrain)
    && await page.locator('#settings-open .packs-badge').count() === 0, `${assets.length} files`);
  const closed = await page.evaluate(() => !document.querySelector('.packs-sheet'));
  await page.locator('#settings-open').click();
  check('Settings marks the area held once the panel is closed', await page.locator('#packs-button[data-held]').waitFor({ state: 'attached', timeout: 30_000 }).then(() => true, () => false) && closed);
  await page.locator('#settings-sheet .sh-sheet-close').click();
  if (process.env.SMOKE_SHOTS) await page.screenshot({ path: join(process.env.SMOKE_SHOTS, 'packs-closed.png') });
  stage('area downloaded');
  // Both groups exercise the real worker over held terrain. An unsplit run shares the download and checks online after repair.
  if (values.group === 'shell') {
    await checkHeldOnline(page);
    check('no page errors', errors.length === 0, errors.join('; '));
    return;
  }

  // Publish a new shell while this map stays open. One reload must reach its HTML with the area still held.
  await publishShell(shipped.index.replace('<body>', '<body data-updated>'));
  void page.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); }).catch(() => {});
  await waitForUpdate(page, 120_000);
  await checkReload(page, 'one reload opens the waiting shell', 'body[data-updated]');
  await presented(page);
  await page.locator('#settings-open').click();
  await page.locator('#packs-button').click();
  check('a frame already held offers no download', await page.locator('.packs-download[data-status="whole"]').waitFor({ timeout: 10_000 }).then(() => true, () => false));
  await page.locator('.packs-menu > summary').click();
  if (process.env.SMOKE_SHOTS) await page.screenshot({ path: join(process.env.SMOKE_SHOTS, 'packs-panel.png') });
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  const withWorker = await warmPresented(page);
  console.log(`warm reload to first forecast: ${withWorker} ms with a held pack`);

  // The document arrives online while every immutable asset network request fails.
  await context.route(`${stack.baseUrl}/assets/**`, route => route.abort('failed'));
  await page.reload();
  check('cached scripts survive an online shell with failed asset requests', await presented(page).then(() => true, () => false));
  await context.unroute(`${stack.baseUrl}/assets/**`);

  // Simulate damage after download, keeping the original headers. The worker holds this route's first tile.
  const launchKey = groundPixels([LAUNCH])[0]!.key;
  const damaged = assets.find(url => isTerrain(url) && url.endsWith(`/${launchKey}.webp`));
  if (!damaged) throw new Error(`No held terrain at ${launchKey}`);
  await page.evaluate(async ({ name, url, bytes }) => {
    const cache = await caches.open(name);
    const held = await cache.match(url);
    if (!held) throw new Error('Missing terrain before corruption');
    await cache.put(url, new Response(new Uint8Array(bytes), { headers: held.headers }));
  }, { name: assetCache, url: damaged, bytes: [...DOT] });

  // A launch saved inside the area: the next sync, which opening the app starts, stores its point forecast.
  await page.evaluate(launch => {
    localStorage.setItem('av.packs.network', 'any');
    localStorage.setItem('preview-favorite-sites', JSON.stringify([launch]));
  }, LAUNCH);
  await page.reload();
  await presented(page);
  const launchStored = () => page.evaluate<boolean>(`(async () => {
    const open = indexedDB.open('av-packs');
    const db = await new Promise((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
    const keys = await new Promise(resolve => { const request = db.transaction('points').objectStore('points').getAllKeys(); request.onsuccess = () => resolve(request.result); });
    db.close();
    return keys.some(key => key[1] === 'done' && key[2] === '${LAUNCH.lat},${LAUNCH.lon}');
  })()`);
  let launchHeld = false;
  for (const deadline = Date.now() + 120_000; !launchHeld && Date.now() < deadline; await page.waitForTimeout(500)) launchHeld = await launchStored();
  check('a saved launch\'s forecast downloads', launchHeld);
  const terrainRestored = () => page.evaluate(async ({ name, url, bytes }) => {
    const tile = await (await caches.open(name)).match(url);
    if (!tile) return false;
    const body = new Uint8Array(await tile.arrayBuffer());
    return body.length === bytes.length && body.every((value, i) => value === bytes[i]);
  }, { name: assetCache, url: damaged, bytes: [...TERRAIN] });
  for (const deadline = Date.now() + 15_000; !await terrainRestored(); await page.waitForTimeout(250)) {
    if (Date.now() >= deadline) throw new Error('Sync left a damaged terrain tile in the pack');
  }
  check('sync replaces a corrupt held terrain tile before going offline', true);
  stage('terrain repaired');
  if (!values.group) {
    await checkHeldOnline(page);
    await page.setViewportSize(AREA_SIZE);
    await page.goto(`${stack.baseUrl}/?${VIEW}`);
    await presented(page);
  }

  // Playwright can serve a routed fixture even offline. Reject terrain network misses through the export.
  await context.route(terrainUrl, route => route.abort('internetdisconnected'));
  await context.setOffline(true);
  const worker = context.serviceWorkers()[0];
  check('the worker is offline too', !!worker && await worker.evaluate(() => fetch('/sw-off.json', { cache: 'no-store' }).then(() => false, () => true)));
  await page.reload();
  check('shell loads offline', await page.locator('#app canvas').first().waitFor({ timeout: 30_000 }).then(() => true, () => false));
  check('the held forecast draws offline', stored && await presented(page).then(() => true, () => false));
  // Settings holds the offline areas and is not in the startup bundle: it has to open with no network.
  await page.locator('#settings-open').click();
  check('Settings opens offline', await page.locator('#settings-sheet').waitFor({ timeout: 10_000 }).then(() => true, () => false));
  await page.keyboard.press('Escape');
  await page.locator('#settings-sheet').waitFor({ state: 'detached', timeout: 5_000 });
  // Offline Cloud cover and Visibility render real stored chunks with valid hover readouts.
  const cloudOffline = await checkOfflineField(page, 'cloud-cover-total', 'Cloud cover', /\d+\s*%/);
  check('Cloud cover renders non-empty offline', cloudOffline.ok, cloudOffline.detail);
  const visOffline = await checkOfflineField(page, 'visibility', 'Visibility', /\d+(?:\.\d+)?\s*(?:km|m|mi)/);
  check('Visibility renders non-empty offline', visOffline.ok, visOffline.detail);
  // XC Reach offline honesty: selectable on stored builds (#1693) and surfaces visible offline notice when XC tiles are absent.
  await page.locator('#layers-open').click();
  const xcTile = page.locator('#layers-sheet button.layers-tile[data-field="xc-distance"]');
  await xcTile.waitFor({ state: 'visible', timeout: 10_000 });
  const xcElsewhere = await xcTile.getAttribute('data-elsewhere') !== null;
  await xcTile.click();
  await page.locator('#tile-error:not([hidden])').waitFor({ timeout: 10_000 }).catch(() => {});
  const xcOfflineState = await page.evaluate(() => ({
    tileError: (() => { const el = document.querySelector<HTMLElement>('#tile-error'); return el && !el.hidden ? el.textContent?.trim() ?? '' : ''; })(),
    frameStatus: document.querySelector('#frame-status')?.textContent?.trim() ?? ''
  }));
  check('XC Reach shows honest offline state', !xcElsewhere && xcOfflineState.tileError === 'Offline: XC reach unavailable' && xcOfflineState.frameStatus.includes('Offline: XC reach unavailable'), JSON.stringify({ xcElsewhere, ...xcOfflineState }));
  // Restore Lift before subsequent checks.
  await page.locator('#layer-picker button[data-field="lift"]').click();
  await page.locator('#tile-error[hidden]').waitFor({ state: 'attached', timeout: 10_000 }).catch(() => {});
  stage('offline fields');
  // Terrain finer than the area holds reads as missing, so the map climbs to the held tile under it; elsewhere the failure stands.
  const terrain = await page.evaluate(async ({ template, points }) => Promise.all(points.map(async ([z, lat, lon]) => {
    const n = 2 ** z, x = Math.floor((lon + 180) / 360 * n), y = Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * n);
    return (await fetch(template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))).catch(() => null))?.status ?? 0;
  })), { template: DEM_TILES[0]!, points: [[DEM_PACK_ZOOM, LAUNCH.lat, LAUNCH.lon], [DEM_PACK_ZOOM + 2, LAUNCH.lat, LAUNCH.lon], [18, LAUNCH.lat, LAUNCH.lon], [DEM_PACK_ZOOM, 0, 0], [DEM_PACK_ZOOM + 2, 0, 0]] });
  check('terrain past the held zoom reads as missing offline', JSON.stringify(terrain) === '[200,404,404,0,0]', JSON.stringify(terrain));
  // Non-vacuous z13+ 3D terrain offline under real firstParent >= 11 geometry:
  // clamps offline firstParent to DEM_PACK_ZOOM (no z12 404 request) and stays raised without "3D unavailable".
  await page.setViewportSize(TERRAIN_SIZE);
  await page.goto(`${stack.baseUrl}/?${TERRAIN_3D_VIEW}`);
  const offline3d = await check3DTerrainRaised(page);
  check('3D terrain stays raised offline at z14.9 (firstParent >= 11)', offline3d.ok && !offline3d.z12Requested, offline3d.detail);
  stage('offline terrain');
  await page.setViewportSize(AREA_SIZE);
  // The saved launch's point card, Snowglobe 3D, and Windgram, from the device.
  await page.goto(`${stack.baseUrl}/?${VIEW}&site=${LAUNCH.lat.toFixed(5)},${LAUNCH.lon.toFixed(5)}`);
  await presented(page);
  const card = await page.locator('#point-summary .point-line').first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
  check('a saved launch\'s point card opens offline', launchHeld && card && await page.locator('.point-summary-failed').count() === 0);
  // Open shared 3D view offline from the point card, verify WebGL canvas + offline badge render, and close cleanly.
  await page.locator('#point-summary .point-more > summary').click();
  await page.locator('#point-summary [data-point-action="snowglobe"]').click();
  const sgCanvas = page.locator('.v1-r3d-overlay canvas.route3d-canvas');
  const sgOpen = await sgCanvas.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false);
  const sgConsoleReady = await page.locator('.v1-r3d-overlay .r3d-console').waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
  const sgState = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('.v1-r3d-overlay canvas.route3d-canvas');
    const box = canvas?.getBoundingClientRect();
    return {
      width: Math.round(box?.width ?? 0),
      height: Math.round(box?.height ?? 0),
      focused: document.activeElement?.matches('.v1-r3d-close'),
      covered: document.getElementById('map')?.inert,
      // Airspace coverage has a separate notice after the terrain or forecast status.
      lack: document.querySelector('.v1-r3d-overlay .v1-r3d-lack')?.textContent?.split(' · ')[0]
    };
  });
  await page.locator('.v1-r3d-overlay .v1-r3d-close').click();
  const sgClosed = await page.locator('.v1-r3d-overlay').waitFor({ state: 'detached', timeout: 10_000 }).then(() => true, () => false);
  check('3D puts focus on Close and covers the map until exit', !!sgState.focused && !!sgState.covered && await page.locator('#map').evaluate(el => !el.hasAttribute('inert')), JSON.stringify(sgState));
  check('3D view renders offline via shared engine and closes cleanly', sgOpen && sgConsoleReady && sgState.width > 100 && sgState.height > 100 && sgState.lack === 'Offline' && sgClosed, JSON.stringify({ sgOpen, sgConsoleReady, sgClosed, ...sgState }));
  await page.locator('#point-summary [data-point-action="windgram"]').first().click().catch(() => {});
  const windgram = await page.locator('#point-body .av-point-series').first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
  check('its Windgram draws offline', launchHeld && windgram && await page.locator('#point-card .point-status').isHidden(), await page.locator('#point-card .point-status').textContent() ?? '');
  if (process.env.SMOKE_SHOTS) await page.screenshot({ path: join(process.env.SMOKE_SHOTS, 'packs-offline-windgram.png') });
  // The route's .xctsk offline: the ground under it comes from the terrain the area holds.
  const offline = await xctskHeights(page, `${stack.baseUrl}/?${VIEW}&route=${ROUTE}`).catch((error: unknown) => [String(error)]);
  check('a route inside the area downloads offline with its ground heights', offline.length === 2 && offline.every(height => height === GROUND_M), JSON.stringify(offline));
  // Online-only route actions offline: Suggest (/route-estimate) is disabled and Wave (/transect) shows visible Offline status.
  const routeReady = await page.locator('#route-more > summary').waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
  let suggestDisabled = false;
  let waveText: string | null = '';
  if (routeReady) {
    await page.locator('#route-more > summary').click();
    const suggestBtn = page.locator('#route-more button[title="Suggest XC route"]');
    await suggestBtn.waitFor({ state: 'visible', timeout: 5_000 });
    suggestDisabled = await suggestBtn.isDisabled();
    await page.locator('#route-more > summary').click();
    await page.locator('#route-more:not([open])').waitFor({ state: 'attached', timeout: 5_000 }).catch(() => {});
    await page.locator('.route-mode button', { hasText: 'Wave' }).click();
    const waveOffline = page.locator('.route-profile.wave-empty[role="status"]');
    waveText = await waveOffline.waitFor({ state: 'visible', timeout: 10_000 }).then(() => waveOffline.textContent(), () => '');
    await page.locator('.route-mode button', { hasText: 'XC' }).click();
  }
  check('Route Suggest (/route-estimate) is honestly disabled offline', routeReady && suggestDisabled);
  check('Wave transect (/transect) shows visible Offline status', routeReady && waveText?.trim() === 'Offline', JSON.stringify(waveText?.trim() ?? ''));
  if (process.env.SMOKE_SHOTS) await page.screenshot({ path: join(process.env.SMOKE_SHOTS, 'packs-offline.png') });
  stage('offline launch and route');
  // A download that stopped half way: the run is not whole and lacks its last hour, and what is stored of it still draws.
  // A string: the bundler's helpers do not exist in the page.
  const cut = await page.evaluate<{ gone: number; kept: number }>(`(async () => {
    const open = indexedDB.open('av-packs');
    const db = await new Promise((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
    const tx = db.transaction(['packs', 'tiles'], 'readwrite');
    const packs = await new Promise(resolve => { const request = tx.objectStore('packs').getAll(); request.onsuccess = () => resolve(request.result); });
    for (const pack of packs) tx.objectStore('packs').put({ ...pack, whole: false, builds: pack.builds.map(build => ({ ...build, held: false })) });
    const keys = await new Promise(resolve => { const request = tx.objectStore('tiles').getAllKeys(); request.onsuccess = () => resolve(request.result); });
    const last = keys.map(key => key[1]).sort().at(-1), gone = keys.filter(key => key[1] === last);
    for (const key of gone) tx.objectStore('tiles').delete(key);
    await new Promise(resolve => { tx.oncomplete = resolve; });
    db.close();
    const channel = new BroadcastChannel('av-packs'); channel.postMessage('changed'); channel.close();
    return { gone: gone.length, kept: keys.length - gone.length };
  })()`);
  await page.reload();
  check('an unfinished download draws offline', stored && cut.gone > 0 && cut.kept > 0 && await presented(page).then(() => true, () => false), JSON.stringify(cut));
  await context.setOffline(false);
  await context.unroute(terrainUrl);

  stage('partial pack offline');
  // A saved launch asks for a pack of its own on every load: switched off, it gets none.
  await page.evaluate(() => localStorage.setItem('preview-favorite-sites', JSON.stringify([{ name: 'Launch', lat: 40, lon: -100 }])));
  await writeFile(join(stack.outDir!, 'sw-off.json'), '{ "off": true }\n');
  // The saved launch refresh holds this lock through its switch check and storage cleanup.
  await page.addInitScript(() => {
    navigator.locks.request = new Proxy(navigator.locks.request, {
      async apply(request, locks, args) {
        const result = await Reflect.apply(request, locks, args);
        if (args[0] === 'av-packs') performance.mark('smoke:refreshed');
        return result;
      }
    });
  });
  const refreshed = () => page.waitForFunction(() => performance.getEntriesByName('smoke:refreshed').length > 0, undefined, { timeout: 30_000 });
  await page.goto(`${stack.baseUrl}/?${VIEW}&wind=0&clouds=0&rain=0`);
  await presented(page);
  // The browser may hold the unregistration back behind its own update check; what must hold at once is that nothing stored is left or served.
  const state = () => page.evaluate(async () => ({
    caches: (await caches.keys()).filter(name => name.startsWith('av-')), flag: localStorage.getItem('av.packs'),
    packs: await new Promise<number>(resolve => { const open = indexedDB.open('av-packs'); open.onsuccess = () => { const db = open.result; if (!db.objectStoreNames.contains('packs')) { db.close(); resolve(0); return; } const count = db.transaction('packs').objectStore('packs').count(); count.onsuccess = () => { db.close(); resolve(count.result); }; }; open.onerror = () => resolve(-1); }),
    registrations: (await navigator.serviceWorker.getRegistrations()).length
  }));
  const empty = (snapshot: Awaited<ReturnType<typeof state>>) =>
    snapshot.caches.length === 0 && snapshot.flag === null && snapshot.packs === 0;
  // Allow the saved launch refresh to run. Opening the database during teardown can block its deletion.
  await refreshed();
  const killed = await state();
  check('kill switch deletes everything the worker stored', empty(killed), JSON.stringify(killed));
  await page.reload();
  await presented(page);
  await refreshed();
  const after = await state();
  check('the next load stores nothing', empty(after), JSON.stringify(after));
  stage('kill switch');
  check('no page errors', errors.length === 0, errors.join('; '));
}

try {
  if (values.group !== 'area') await checkShell();
  await checkArea();
} finally {
  await browser.close();
  await stack.close();
  await data.dispose();
}
console.table(checks);
if (checks.some(item => !item.ok)) process.exit(1);
