/**
 * `pnpm smoke:web`: v1 and v2 from one built site, as a deploy ships them, against the real API over the Alpine test forecast. First v1 answers at
 * `/`, then the two are swapped under a phone that has the app installed.
 */
import { spawnSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { buildWorker } from '../apps/preview/vite.config.js';
import { startFixtureStack } from './fixture-stack.js';
import { AIRSPACE_RELEASE, landAnswer } from './fixtures/alps-land.js';
import { prepareAlpsData } from './fixtures/alps.js';
import { joinFronts } from './fronts.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VITE = fileURLToPath(new URL('../apps/web/node_modules/vite/bin/vite.js', import.meta.url));
/** What stands on the page once each app runs. */
const V1 = '.ck-track, .ct-track';
const V2 = '[data-shell="ready"] .timebar';
const PLACE = 'lat=47.1200&lon=11.3300&z=10.6';
const LOADS_MS = 30_000;
const PHONE = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  locale: 'en-GB',
  timezoneId: 'Europe/Vienna'
};
function must(ok: unknown, what: string): void {
  if (!ok) throw new Error(what);
  console.log(`WEB ok ${what}`);
}

/* ---- the site, with either app in front ---- */
const data = await prepareAlpsData();
const stack = await startFixtureStack(data, undefined, true);
const { apiUrl, baseUrl } = stack;
const site = stack.outDir!;
const web = join(data.root, 'web-dist');
async function buildWeb(): Promise<void> {
  const { status } = spawnSync(
    process.execPath,
    [VITE, 'build', '--outDir', web, '--emptyOutDir', '--logLevel', 'warn'],
    {
      cwd: join(ROOT, 'apps/web'),
      stdio: 'inherit',
      env: { ...process.env, AV_API_BASE: apiUrl, VITE_BUILD_REVISION: 'smoke', VITE_AIRSPACE: AIRSPACE_RELEASE }
    }
  );
  if (status) throw new Error('v2 did not build');
}
const putInFront = (front: 'v1' | 'v2', build: () => Promise<void>): Promise<boolean> =>
  joinFronts({
    front,
    site,
    web,
    buildWeb: build,
    buildWorker(files) {
      process.env['AV_API_BASE'] = apiUrl;
      const root = join(ROOT, 'apps/preview');
      return buildWorker({ root, mode: 'production', envPrefix: ['VITE_', 'AV_API_BASE'] }, site, files);
    }
  });

/* ---- a phone in the Alps ---- */
/** Hosts that are not ours answer from the files of the fixture. */
const LAND = [
  'https://tiles.openfreemap.org/**',
  'https://tiles.mapterhorn.com/**',
  `**/airspace/${AIRSPACE_RELEASE}/**`
];
/** What the browser itself says about a file that is not there, or about a phone without a signal. */
const EXPECTED = /404|ERR_INTERNET_DISCONNECTED|ERR_FAILED/;
interface Tab {
  readonly page: Page;
  /** Every complaint of the page. */
  readonly wrong: readonly string[];
}
async function openTab(context: BrowserContext, path: string, stands: string): Promise<Tab> {
  const page = await context.newPage();
  const wrong: string[] = [];
  page.on('pageerror', error => wrong.push(String(error).slice(0, 300)));
  page.on('console', message => {
    if (message.type() === 'error' && !EXPECTED.test(message.text())) wrong.push(message.text().slice(0, 300));
  });
  await page.goto(`${baseUrl}${path}`);
  await page.locator(stands).first().waitFor();
  return { page, wrong };
}
async function newPhone(): Promise<BrowserContext> {
  const context = await browser.newContext(PHONE);
  for (const pattern of LAND)
    await context.route(pattern, async route => {
      const answer = landAnswer(route.request().url());
      if (!answer) return route.fulfill({ status: 404, body: '' });
      const { status, type: contentType, body } = answer;
      return route.fulfill({ status, contentType, headers: { 'access-control-allow-origin': '*' }, body });
    });
  return context;
}

/* ---- what has to work ---- */
async function checkInstall(context: BrowserContext, page: Page): Promise<void> {
  const tools = await context.newCDPSession(page);
  const { manifest } = await tools.send('Page.getAppManifest');
  const { installabilityErrors } = await tools.send('Page.getInstallabilityErrors');
  /* a test's window counts as a private one */
  const against = installabilityErrors.map(({ errorId }) => errorId).filter(id => id !== 'in-incognito');
  const isOwn = manifest.startUrl === `${baseUrl}/v2/`;
  must(isOwn && !against.length, `v2 can be installed as an app of its own ${against.join()}`);
}
/** Opens a launch in v2 and answers the link in the address bar. */
async function openLaunch(page: Page): Promise<string> {
  await page.locator('.mark-pin[data-mark^="pin:"][data-form="full"]').first().click();
  await page.locator('.pane-page[data-pane-page="launch"] svg').first().waitFor();
  await page.waitForFunction(() => /[?&]site=/.test(location.search));
  return new URL(page.url()).search;
}
/** v2 beside v1. Answers a tab with v1 in it. */
async function checkSideBySide(context: BrowserContext): Promise<Page> {
  const { page, wrong } = await openTab(context, `/v2/?${PLACE}`, V2);
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.mark-pin[data-mark^="pin:"]').length > 2 &&
      !document.querySelector('.signal[data-late], .loading'),
    undefined,
    { timeout: LOADS_MS }
  );
  must((await page.locator('.mark-pin svg.mark').count()) > 2, 'v2 judges the launches beside v1');
  must((await page.locator('.map canvas').count()) > 0, 'v2 draws the land');
  await checkInstall(context, page);
  const link = await openLaunch(page);
  must(/&t=\d{4}-/.test(link), 'v2 writes the open launch and its hour into the address');
  const old = await openTab(context, `/${link}`, V1);
  await old.page.locator('#point-summary').waitFor();
  const siteIn = (search: string): string | null => new URLSearchParams(search).get('site');
  must(siteIn(new URL(old.page.url()).search) === siteIn(link), 'the same link opens the same launch in v1');
  const complaints = [...wrong, ...old.wrong];
  must(!complaints.length, `neither page complains ${complaints.join(' | ')}`);
  await page.close();
  return old.page;
}
/** v1 lets a new worker take over within three seconds of a reload; a slow machine needs more than one. Answers how many it took. */
async function reloadUntil(page: Page, stands: string, most = 4): Promise<number> {
  for (let reload = 1; reload <= most; reload++) {
    await page.reload();
    const isThere = await page
      .locator(stands)
      .waitFor({ timeout: 10_000 })
      .then(
        () => true,
        () => false
      );
    if (isThere) return reload;
  }
  throw new Error(`${stands} did not come within ${most} reloads`);
}
/** A phone that has v1 with its worker takes the swap as one more update. */
async function checkSwap(context: BrowserContext, page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
  });
  await page.goto(`${baseUrl}/?${PLACE}`);
  must(await page.evaluate(() => navigator.serviceWorker.controller !== null), 'v1 runs under its worker');
  await putInFront('v2', async () => {});
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration())!.update();
  });
  await page.waitForFunction(
    async () => (await navigator.serviceWorker.getRegistration())!.waiting !== null,
    undefined,
    { timeout: LOADS_MS }
  );
  const reloads = await reloadUntil(page, V2);
  must(true, `a tab with v1 in it becomes v2 after the swap, at reload ${reloads}`);
  await (await openTab(context, `/v1/?${PLACE}`, V1)).page.close();
  must(true, 'v1 answers beside v2');
  await context.setOffline(true);
  await page.reload();
  await page.locator(V2).waitFor();
  must(true, 'v2 opens without a signal');
}

const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
try {
  await putInFront('v1', buildWeb);
  const context = await newPhone();
  await checkSwap(context, await checkSideBySide(context));
  await context.close();
} finally {
  await browser.close();
  await stack.close();
  await rm(web, { recursive: true, force: true });
  await data.dispose();
}
