/**
 * `pnpm smoke:web`: v1 and v2 in one built site, as deployed, with the real API and the Alpine test forecast. First with v1 in front, then with
 * v2 in front, then back again.
 */
import { createHash } from 'node:crypto';
import { cp, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, BrowserContextOptions, ConsoleMessage, Page } from 'playwright';
import { encodeRoute } from '@av/client/route/model';
import { profileResponseSchema } from '@av/contracts';
import { DEVICE_HEADER } from '@av/packs/reply';
import { buildWorker } from '../apps/preview/vite.config.js';
import { ANALYTICS_ENV, ANALYTICS_INTEGRITY, ANALYTICS_SCRIPT_SRC } from './analytics.js';
import { LAUNCH, openBrowser } from './built-site.js';
import { checkEntryLoadFailure } from './check-shell.js';
import { FIXTURE_BUILD_ARGS, startFixtureStack } from './fixture-stack.js';
import { AIRSPACE_RELEASE, routeAlpsLand } from './fixtures/alps-land.js';
import { prepareAlpsData } from './fixtures/alps.js';
import { build, joinFronts, viteBuild } from './fronts.js';
import { checkAreas } from './web-areas-smoke.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Elements that each app has once it runs. */
const V1 = '.ck-track, .ct-track';
const V2 = '[data-shell="ready"] .timebar';
const PLACE = 'lat=47.1200&lon=11.3300&z=10.6';
const TIMEOUT_MS = 30_000;
const DOUBLE_TAP_MS = 400;
const PHONE = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  locale: 'en-GB',
  timezoneId: 'Europe/Vienna'
};
function check(isOk: unknown, what: string): void {
  if (!isOk) throw new Error(what);
  console.log(`WEB ok ${what}`);
}

/* ---- the site ---- */
/* Build with analytics enabled so the smoke check verifies page-load-only counting without contacting Cloudflare. */
process.env[ANALYTICS_ENV] = '1';
/* Both fronts, v1's too, build with one airspace release, as a deploy does, so each sees the other's saved areas whole. */
process.env['VITE_AIRSPACE'] = AIRSPACE_RELEASE;
/* The run is nine hours old. Opening the link shows this hour in daylight or the next local noon in the dark. */
const data = await prepareAlpsData({ frameHours: Array.from({ length: 26 }, (_, i) => i + 8) });
const web = join(data.root, 'web-dist');
const stack = await startFixtureStack(data, undefined, true, true, buildWeb);
const { apiUrl, baseUrl } = stack;
const site = stack.outDir!;
const trees = { v1: join(data.root, 'v1-front'), v2: join(data.root, 'v2-front'), v1b: join(data.root, 'v1b-front') };
type Front = keyof typeof trees;
function buildWeb(apiUrl: string): Promise<void> {
  const args = ['--outDir', web, '--emptyOutDir', ...FIXTURE_BUILD_ARGS, '--logLevel', 'warn'];
  const env = { ...process.env, AV_API_BASE: apiUrl, VITE_BUILD_REVISION: 'smoke', VITE_AIRSPACE: AIRSPACE_RELEASE };
  return build(() => viteBuild(args, env));
}
/** Build each deployment's own manifest, assets and worker once, against the same local API. `v1b` has v1 in front of another v2 build. */
async function prepare(tree: Front, build = web): Promise<void> {
  const site = trees[tree];
  const isJoined = await joinFronts({
    front: tree === 'v2' ? 'v2' : 'v1',
    site,
    web: build,
    buildWeb: async () => {},
    buildWorker(files, options) {
      process.env['AV_API_BASE'] = apiUrl;
      const root = join(ROOT, 'apps/preview');
      return buildWorker({ root, mode: 'production', envPrefix: ['VITE_', 'AV_API_BASE'] }, site, files, options);
    }
  });
  if (!isJoined) throw new Error('The site has no v2');
}

/** Keep the same origin and clients across the six deploys, including rollbacks. */
async function deploy(front: Front): Promise<void> {
  // Keep the site readable between the preview server's file lookup and its stream open.
  const next = `${site}.next`;
  await symlink(trees[front], next, 'dir');
  await rename(next, site);
}

/* ---- devices ---- */
/** Tiles of the land and airspace. The files of the fixture replace them. */
const LAND = ['https://tiles.openfreemap.org/', 'https://tiles.mapterhorn.com/'] as const;
const AIRSPACE = `${baseUrl}/airspace/${AIRSPACE_RELEASE}/`;
/** Logged for a tile that does not exist, and without a signal. A missing file of the site itself is an error. */
function isExpected(message: ConsoleMessage): boolean {
  const { url } = message.location();
  const isTile = !url.startsWith(baseUrl) || url.startsWith(AIRSPACE);
  return /ERR_INTERNET_DISCONNECTED|ERR_FAILED/.test(message.text()) || (isTile && /404/.test(message.text()));
}
export interface Tab {
  readonly page: Page;
  readonly errors: readonly string[];
}
async function openTab(context: BrowserContext, path: string, ready: string): Promise<Tab> {
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error).slice(0, 300)));
  page.on('console', message => {
    if (message.type() === 'error' && !isExpected(message)) errors.push(message.text().slice(0, 300));
  });
  await page.goto(`${baseUrl}${path}`);
  await page.locator(ready).first().waitFor();
  return { page, errors };
}
/**
 * A phone on Wi-Fi, where the worker registers in a browser tab too. `av.packs` alone would not do: on a device with no saved area
 * the offline engine clears it, as v1 does.
 */
async function onWifi(context: BrowserContext): Promise<void> {
  await context.addInitScript(() =>
    Object.defineProperty(navigator, 'connection', { value: Object.assign(new EventTarget(), { type: 'wifi' }) })
  );
}
/** An installed app, which replaces its worker while hidden because nobody reloads it. */
async function installed(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const media = matchMedia.bind(window);
    window.matchMedia = query => media(query === '(display-mode: browser)' ? 'not all' : query);
  });
}
async function newDevice(options: BrowserContextOptions = PHONE) {
  const context = await browser.newContext(options);
  const received = new Set<string>();
  await routeAlpsLand(context, baseUrl, address => received.add(address));
  await context.route('https://static.cloudflareinsights.com/**', route => route.abort());
  await context.route('https://cloudflareinsights.com/**', route => route.abort());
  return { context, received };
}
async function until(isReached: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + TIMEOUT_MS;
  while (!(await isReached())) {
    if (Date.now() > end) throw new Error(`Timeout for ${isReached}`);
    await new Promise(done => setTimeout(done, 100));
  }
}
const hasWaiting = (page: Page): Promise<boolean> =>
  page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())!.waiting);
/** After a deploy the new worker waits until the app is hidden. */
async function updateWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration())!.update();
  });
  await until(() => hasWaiting(page));
}
/** Hides the page and shows it again. In between the new worker replaces the old one; then the app reloads. */
async function leaveAndReturn(page: Page): Promise<void> {
  const setHidden = (isHidden: boolean): Promise<void> =>
    page.evaluate(value => {
      Object.defineProperty(document, 'hidden', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, isHidden);
  await setHidden(true);
  await until(async () => !(await hasWaiting(page)));
  await setHidden(false);
}
async function checkOffline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(true);
  await page.reload();
  await page.locator(V2).waitFor();
  await context.setOffline(false);
}

/* ---- checks ---- */
/** The linked route is fitted before the map mounts. The side pane must leave room for the line. */
async function checkWideRoute(): Promise<void> {
  const { context } = await newDevice({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const path = `/v2/?${PLACE}&route=%7B_w%7EGwp_dAzmO%7EzJ%7BmO_%7BJkz%40_fH&routeSpeed=20`;
  const { page } = await openTab(context, path, '[data-id="turn-1"]');
  const distance = await page.evaluate(() => {
    const a = document.querySelector('[data-id="turn-1"]')!.getBoundingClientRect();
    const b = document.querySelector('[data-id="turn-2"]')!.getBoundingClientRect();
    return Math.hypot(a.x - b.x, a.y - b.y);
  });
  check(distance > 100, 'a desktop route link opens with separate turnpoints');
  await context.close();
}

async function checkInstall(context: BrowserContext, page: Page): Promise<void> {
  const tools = await context.newCDPSession(page);
  const { manifest } = await tools.send('Page.getAppManifest');
  const { installabilityErrors } = await tools.send('Page.getInstallabilityErrors');
  /* the window of a test counts as a private one */
  const errors = installabilityErrors.map(({ errorId }) => errorId).filter(id => id !== 'in-incognito');
  const isOwn = manifest.startUrl === `${baseUrl}/v2/`;
  check(isOwn && !errors.length, `v2 can be installed as a separate app ${errors.join()}`);
}
/** Opens a launch in v2. Returns the link in the address bar. */
async function openLaunch(page: Page): Promise<string> {
  await page.locator(LAUNCH).first().click();
  await page.locator('.pane-page[data-pane-page="launch"] svg').first().waitFor();
  await page.waitForFunction(() => /[?&]site=/.test(location.search));
  return new URL(page.url()).search;
}
/** v1 in front and v2 at `/v2/`. Returns a tab with v1. */
async function checkSideBySide(context: BrowserContext, received: ReadonlySet<string>): Promise<Page> {
  const html = await readFile(join(site, 'v2/index.html'), 'utf8');
  check((html.match(/rel="modulepreload"/g) ?? []).length > 2, 'v2 preloads the modules of its first look');
  const { page, errors } = await openTab(context, `/v2/?${PLACE}&airspace=1`, V2);
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.mark-pin[data-mark^="pin:"]').length > 2 &&
      !document.querySelector('.signal[data-late], .loading'),
    undefined,
    { timeout: TIMEOUT_MS }
  );
  check((await page.locator('.mark-pin svg.mark').count()) > 2, 'v2 has verdicts for the launches');
  const status = await page.evaluate(() => document.querySelector('.signal button')?.getAttribute('aria-label') ?? '');
  check(!/missing/i.test(status), `v2 has rain, wind and airspace ${status}`);
  await page.locator('canvas.maplibregl-canvas').waitFor();
  await until(() => LAND.every(address => received.has(address)));
  check(true, 'v2 loads the land');
  await checkInstall(context, page);
  const link = await openLaunch(page);
  check(/&t=\d{4}-/.test(link), 'v2 writes the open launch and the hour into the address');
  await checkSwitch(page);
  check(!errors.length, `no errors in either console ${errors.join(' | ')}`);
  return page;
}
/** The settings of each version open the same launch in the other one. The tab ends with v1. */
async function checkSwitch(page: Page): Promise<void> {
  const siteNow = (): string | null => new URL(page.url()).searchParams.get('site');
  const site = siteNow();
  const toV1 = async (): Promise<void> => {
    await page.locator('[data-act="show:search"]').click();
    /* both buttons are at the same place, where a fast second tap is that of a double tap */
    await page.waitForTimeout(DOUBLE_TAP_MS);
    await page.locator('[data-act="show:settings"]').click();
    await page.locator('[data-act="version:/"]').click();
    await page.locator('#point-summary').waitFor();
  };
  await toV1();
  check(siteNow() === site, 'v2 opens the same launch in v1');
  await page.locator('#settings-open').click();
  await page.locator('#settings-sheet [aria-label="Version"] button', { hasText: 'v2' }).click();
  await page.locator('[data-pane-page="launch"]').waitFor();
  check(new URL(page.url()).pathname === '/v2/' && siteNow() === site, 'v1 opens the same launch in v2');
  await toV1();
}
/** Reloads until the element appears. Both apps activate a new worker within three seconds of a reload, which a slow machine can miss once. */
async function reloadUntil(page: Page, ready: string, max = 4): Promise<number> {
  for (let reload = 1; reload <= max; reload++) {
    /* the app can reload itself at the same moment, which stops this one */
    await page.reload({ waitUntil: 'commit', timeout: 10_000 }).catch(() => null);
    const isReady = await page
      .locator(ready)
      .first()
      .waitFor({ timeout: 10_000 })
      .then(
        () => true,
        () => false
      );
    if (isReady) return reload;
  }
  throw new Error(`No ${ready} after ${max} reloads`);
}
/** With v1 in front, opening `/v2/` registers `/sw.js`, caches `/v2/precache.json`, and reloads `/v2/` offline. */
async function checkV2Offline(): Promise<void> {
  const { context } = await newDevice();
  await onWifi(context);
  const { page, errors } = await openTab(context, `/v2/?${PLACE}`, V2);
  await until(() =>
    page.evaluate(async () => {
      if (!navigator.serviceWorker.controller) return false;
      const names = await caches.keys();
      const name = names.find(key => key.startsWith('av-v2-'));
      return Boolean(name && (await (await caches.open(name)).match('/v2/index.html')));
    })
  );
  await checkOffline(context, page);
  check(!errors.length, `v2 at /v2/ reloads offline with v1 in front ${errors.join(' | ')}`);
  await context.close();
}

/** A phone with v1 and its worker gets v2 as an update. */
async function checkSwap(context: BrowserContext, page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
  });
  await page.goto(`${baseUrl}/?${PLACE}`);
  check(await page.evaluate(() => navigator.serviceWorker.controller !== null), 'v1 has its worker');
  await deploy('v2');
  await updateWorker(page);
  check(true, `an open v1 becomes v2 after reload ${await reloadUntil(page, V2)}`);
  await (await openTab(context, `/v1/?${PLACE}`, V1)).page.close();
  check(true, 'v1 opens at /v1/');
  await checkOffline(context, page);
  check(true, 'v2 opens without a signal');
  const home = await openTab(context, `/v2/?${PLACE}`, V2);
  await checkOffline(context, home.page);
  check(!home.errors.length, `v2 at /v2/ opens without a signal after the swap ${home.errors.join(' | ')}`);
  await home.page.close();
}
/** With v2 in front, a route saved by v1 still supplies v2's midpoint after the replacement fails. */
async function checkKeptRoute(): Promise<void> {
  const { context } = await newDevice({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const line = (lat: number): string =>
    encodeURIComponent(
      encodeRoute([
        { lat, lon: 11.2 },
        { lat, lon: 11.46 }
      ])
    );
  const original = `?${PLACE}&route=${line(47.12)}`;
  const { page } = await openTab(context, `/v1/${original}`, '[data-route]');
  await page.locator('summary[aria-label="Download or share"]').click();
  await page.locator('#route-offline').click();
  await page.locator('.route-offline-state[data-status="whole"]').waitFor();

  const share = page.locator('[data-act="route-page:send"]').first();
  await page.goto(`${baseUrl}/${original}`);
  await share.click();
  await page.getByRole('switch', { name: 'Keep offline, downloaded', exact: true }).waitFor();
  check(true, 'v2 shows the full route saved by v1 as downloaded without a zero-day cap');

  await page.goto(`${baseUrl}/?${PLACE}&route=${line(47.4)}`);
  await share.click();
  const catalog = '**/v1/catalog*';
  await context.route(catalog, route =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { models: [{ model: data.model, available: false }] }
    })
  );
  await page.locator('[data-act="route-offline"]').click();
  await page.locator('[data-act="area-refresh:route"]').waitFor();
  await context.unroute(catalog);

  await context.setOffline(true);
  await page.goto(`${baseUrl}/${original}`);
  await page.locator('[data-id="turn-1"]').first().waitFor();
  const frame = data.frames[5]!.id;
  const midpoint = `${apiUrl}/v1/models/${data.model}/runs/${data.buildId}/profile?lat=47.12&lon=11.33&frame=${frame}&layers=storm-level`;
  const body = await page.evaluate(
    async ([url, header]) => {
      const response = await fetch(url);
      return response.ok && response.headers.get(header) === '1' ? response.json() : null;
    },
    [midpoint, DEVICE_HEADER] as const
  );
  const held = profileResponseSchema.parse(body);
  check(
    held.buildId === data.buildId && held.frames.some(f => f.id === frame && f.profile.status === 'valid'),
    'v2 reopens offline with the original midpoint profile after an unavailable run stopped the move'
  );
  await context.close();
}
/** v2 installs its own worker, and an open v2 becomes v1 again if the swap is undone. */
async function checkWayBack(name: string, renew: (page: Page) => Promise<unknown>): Promise<void> {
  const { context } = await newDevice();
  await installed(context);
  await deploy('v2');
  const { page } = await openTab(context, `/?${PLACE}`, V2);
  await until(() => page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.active));
  await checkOffline(context, page);
  check(true, 'v2 installs its worker');
  await deploy('v1');
  await updateWorker(page);
  await renew(page);
  await page.locator(V1).first().waitFor({ timeout: TIMEOUT_MS });
  check(true, `an open v2 becomes v1 after ${name}`);
  await context.close();
}

const BEACON_STUB = `(() => {
  const script = document.currentScript || document.querySelector('script[data-cf-beacon]');
  const config = JSON.parse(script?.getAttribute('data-cf-beacon') || '{}');
  const send = () => navigator.sendBeacon('https://cloudflareinsights.com/cdn-cgi/rum', new Blob([JSON.stringify({ token: config.token })], { type: 'application/json' }));
  send();
  if (config.spa !== false) {
    for (const method of ['pushState', 'replaceState']) {
      const original = history[method];
      history[method] = function (...args) { const result = original.apply(this, args); send(); return result; };
    }
    window.navigation?.addEventListener('navigate', send);
  }
})();`;
const BEACON_STUB_INTEGRITY = `sha512-${createHash('sha512').update(BEACON_STUB).digest('base64')}`;

async function dragMap(page: Page, count: number): Promise<void> {
  const box = (await page.locator('canvas.maplibregl-canvas').boundingBox())!;
  const cx = box.x + box.width * 0.55;
  const cy = box.y + box.height * 0.45;
  for (let i = 0; i < count; i++) {
    const dx = i % 2 === 0 ? 40 : -40;
    const dy = i % 2 === 0 ? 15 : -15;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + dx, cy + dy, { steps: 3 });
    await page.mouse.up();
  }
}

/** One analytics post per page load; none for drags, launch opens, zooms, or private launch pages. */
async function checkAnalytics(): Promise<void> {
  const analyticsSite = join(data.root, 'analytics-front');
  await cp(trees.v1, analyticsSite, { recursive: true });
  for (const file of ['index.html', 'v2/index.html']) {
    const html = await readFile(join(trees.v1, file), 'utf8');
    check(
      html.includes(ANALYTICS_SCRIPT_SRC) &&
        html.includes(ANALYTICS_INTEGRITY) &&
        /&quot;spa&quot;:false|"spa":false/.test(html),
      `${file} embeds the pinned Cloudflare analytics script with spa disabled`
    );
    await writeFile(join(analyticsSite, file), html.replace(ANALYTICS_INTEGRITY, BEACON_STUB_INTEGRITY));
  }
  const launchShell = await readFile(join(trees.v1, 'launches.html'), 'utf8');
  check(!launchShell.includes('cloudflareinsights.com'), 'launches.html omits the analytics script');

  const next = `${site}.next`;
  await symlink(analyticsSite, next, 'dir');
  await rename(next, site);

  const { context } = await newDevice();
  let posts = 0;
  await context.route('https://static.cloudflareinsights.com/**', route => {
    if (route.request().url() !== ANALYTICS_SCRIPT_SRC) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      headers: { 'access-control-allow-origin': '*' },
      body: BEACON_STUB
    });
  });
  await context.route('https://cloudflareinsights.com/**', route => {
    if (route.request().method() === 'POST') posts++;
    return route.fulfill({ status: 204, body: '' });
  });

  const v2 = await openTab(context, `/v2/?${PLACE}`, V2);
  await v2.page.locator('canvas.maplibregl-canvas').waitFor();
  await v2.page.locator(LAUNCH).first().waitFor();
  await until(() => posts >= 1);
  check(posts === 1, 'v2 sends one analytics post on load');
  await dragMap(v2.page, 10);
  await openLaunch(v2.page);
  const v2Box = (await v2.page.locator('canvas.maplibregl-canvas').boundingBox())!;
  await v2.page.mouse.move(v2Box.x + v2Box.width * 0.6, v2Box.y + v2Box.height * 0.5);
  await v2.page.mouse.wheel(0, -180);
  await v2.page.waitForTimeout(400);
  check(
    posts === 1 && !v2.errors.length,
    `v2 sends no extra posts after 10 drags, launch open and zoom (${posts}) ${v2.errors.join(' | ')}`
  );
  await v2.page.close();

  posts = 0;
  const v1 = await openTab(context, `/?${PLACE}`, V1);
  await v1.page.locator('canvas.maplibregl-canvas').waitFor();
  await until(() => posts >= 1);
  check(posts === 1, 'v1 sends one analytics post on load');
  await dragMap(v1.page, 10);
  const v1Box = (await v1.page.locator('canvas.maplibregl-canvas').boundingBox())!;
  const zoomIn = v1.page.locator('button[aria-label="Zoom in"]');
  if (await zoomIn.isVisible()) await zoomIn.click();
  else {
    await v1.page.mouse.move(v1Box.x + v1Box.width * 0.5, v1Box.y + v1Box.height * 0.5);
    await v1.page.mouse.wheel(0, -180);
  }
  await v1.page.mouse.click(v1Box.x + v1Box.width * 0.5, v1Box.y + v1Box.height * 0.5);
  await v1.page.waitForTimeout(400);
  check(
    posts === 1 && !v1.errors.length,
    `v1 sends no extra posts after 10 drags, zoom and map tap (${posts}) ${v1.errors.join(' | ')}`
  );
  await v1.page.close();

  posts = 0;
  const priv = await openTab(context, '/launches/@47.1200,11.3300', '.launches-shell');
  await priv.page.waitForTimeout(400);
  check(
    posts === 0 && !priv.errors.length,
    `private launch page sends no analytics post (${posts}) ${priv.errors.join(' | ')}`
  );
  await context.close();
}

const browser = await openBrowser();
try {
  await cp(site, trees.v2, { recursive: true });
  await cp(site, trees.v1b, { recursive: true });
  await rename(site, trees.v1);
  await Promise.all([prepare('v1'), prepare('v2')]);
  await deploy('v1');
  const { context, received } = await newDevice();
  const [page] = await Promise.all([checkSideBySide(context, received), checkWideRoute(), checkV2Offline()]);
  await checkSwap(context, page);
  await context.close();
  await checkKeptRoute();
  await checkWayBack('a pause', leaveAndReturn);
  await checkWayBack('a reload', page => reloadUntil(page, V1));
  await checkAreas({
    baseUrl,
    doubleTapMs: DOUBLE_TAP_MS,
    place: PLACE,
    v1: V1,
    v2: V2,
    v1Tree: trees.v1,
    site,
    web,
    newDevice,
    openTab,
    onWifi,
    installed,
    deploy,
    prepareOther: other => prepare('v1b', other),
    until,
    updateWorker,
    reloadUntil,
    check
  });
  const { context: bootContext } = await newDevice({ ...PHONE, serviceWorkers: 'block' });
  try {
    await checkEntryLoadFailure(() => bootContext.newPage(), baseUrl, [
      { path: `/?${PLACE}`, ready: V1 },
      { path: `/v2/?${PLACE}`, ready: V2 },
      { path: '/launches/@47.1200,11.3300', ready: '.launch-wg-panel .launch-chart-host svg' }
    ]);
    check(true, 'entry 404 shows Reload and blocked third-party script shows none on /, /v2/, and launches');
  } finally {
    await bootContext.close();
  }
  await checkAnalytics();
} finally {
  await browser.close();
  await stack.close();
  await data.dispose();
}
