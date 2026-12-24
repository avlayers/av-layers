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
const V1 = '.ck-track, .ct-track';
const V2 = '[data-shell="ready"] .timebar';
const PLACE = 'lat=47.1200&lon=11.3300&z=10.6';
const say = (text: string): void => {
  console.log(`WEB ${text}`);
};
const must = (ok: unknown, what: string): void => {
  if (!ok) throw new Error(what);
  say(`ok ${what}`);
};

/** A phone in the Alps: the two public tile hosts and the airspace release answer from the sample's files. */
async function phone(context: BrowserContext): Promise<{ readonly page: Page; readonly wrong: string[] }> {
  const wrong: string[] = [];
  const land = (url: string) => {
    const answer = landAnswer(url);
    return (
      answer && {
        status: answer.status,
        contentType: answer.type,
        headers: { 'access-control-allow-origin': '*' },
        body: answer.body
      }
    );
  };
  for (const pattern of [
    'https://tiles.openfreemap.org/**',
    'https://tiles.mapterhorn.com/**',
    `**/airspace/${AIRSPACE_RELEASE}/**`
  ])
    await context.route(pattern, async route => {
      const answer = land(route.request().url());
      await (answer ? route.fulfill(answer) : route.fulfill({ status: 404, body: '' }));
    });
  const page = await context.newPage();
  page.on('pageerror', error => wrong.push(String(error).slice(0, 300)));
  page.on('console', message => {
    if (message.type() === 'error' && !/404|ERR_INTERNET_DISCONNECTED|ERR_FAILED/.test(message.text()))
      wrong.push(message.text().slice(0, 300));
  });
  return { page, wrong };
}

const data = await prepareAlpsData();
const stack = await startFixtureStack(data, undefined, true);
const site = stack.outDir!;
const web = join(data.root, 'web-dist');
const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
const screen = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  locale: 'en-GB',
  timezoneId: 'Europe/Vienna'
};
const env = {
  ...process.env,
  AV_API_BASE: stack.apiUrl,
  VITE_BUILD_REVISION: 'smoke',
  VITE_AIRSPACE: AIRSPACE_RELEASE
};
const vite = fileURLToPath(new URL('../apps/web/node_modules/vite/bin/vite.js', import.meta.url));
const join2 = (front: 'v1' | 'v2', build: boolean): Promise<void> =>
  joinFronts({
    front,
    site,
    web,
    buildWeb: async () => {
      if (
        build &&
        spawnSync(process.execPath, [vite, 'build', '--outDir', web, '--emptyOutDir', '--logLevel', 'warn'], {
          cwd: join(ROOT, 'apps/web'),
          stdio: 'inherit',
          env
        }).status
      )
        throw new Error('v2 did not build');
    },
    buildWorker: files => {
      process.env['AV_API_BASE'] = stack.apiUrl;
      return buildWorker(
        { root: join(ROOT, 'apps/preview'), mode: 'production', envPrefix: ['VITE_', 'AV_API_BASE'] },
        site,
        files
      );
    }
  });
try {
  await join2('v1', true);
  const context = await browser.newContext(screen);
  const { page, wrong } = await phone(context);
  await page.goto(`${stack.baseUrl}/v2/?${PLACE}`);
  await page.locator(V2).waitFor();
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.mark-pin[data-mark^="pin:"]').length > 2 &&
      !document.querySelector('.signal[data-late], .loading'),
    undefined,
    { timeout: 30_000 }
  );
  must((await page.locator('.mark-pin svg.mark').count()) > 2, 'v2 judges the launches beside v1');
  must((await page.locator('.map canvas').count()) > 0, 'v2 draws the land');
  const tools = await context.newCDPSession(page);
  const { manifest } = await tools.send('Page.getAppManifest');
  const { installabilityErrors } = await tools.send('Page.getInstallabilityErrors');
  /* a test's window counts as a private one */
  const against = installabilityErrors
    .filter(({ errorId }) => errorId !== 'in-incognito')
    .map(({ errorId }) => errorId);
  must(
    manifest.startUrl === `${stack.baseUrl}/v2/` && !against.length,
    `v2 can be installed as an app of its own ${against.join()}`
  );
  await page.locator('.mark-pin[data-mark^="pin:"][data-form="full"]').first().click();
  await page.locator('.pane-page[data-pane-page="launch"] svg').first().waitFor();
  await page.waitForFunction(() => /[?&]site=/.test(location.search));
  const link = new URL(page.url()).search;
  must(/&t=\d{4}-/.test(link), 'v2 writes the open launch and its hour into the address');

  const { page: old, wrong: oldWrong } = await phone(context);
  await old.goto(`${stack.baseUrl}/${link}`);
  await old.locator(V1).first().waitFor();
  await old.locator('#point-summary').waitFor();
  must(
    new URL(old.url()).searchParams.get('site') === new URLSearchParams(link).get('site'),
    'the same link opens the same launch in v1'
  );
  must(!wrong.length && !oldWrong.length, `neither page complains ${[...wrong, ...oldWrong].join(' | ')}`);

  /* a phone that has v1 with its worker takes the swap as one more update */
  await old.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
  });
  await old.goto(`${stack.baseUrl}/?${PLACE}`);
  must(await old.evaluate(() => navigator.serviceWorker.controller !== null), 'v1 runs under its worker');
  await page.close();
  await join2('v2', false);
  await old.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration())!.update();
  });
  await old.waitForFunction(
    async () => (await navigator.serviceWorker.getRegistration())!.waiting !== null,
    undefined,
    { timeout: 30_000 }
  );
  /* v1 lets a new worker take over within three seconds of a reload; a slow machine needs one more */
  let reloads = 0;
  do {
    await old.reload();
    reloads++;
  } while (
    !(await old
      .locator(V2)
      .waitFor({ timeout: 10_000 })
      .then(
        () => true,
        () => false
      )) &&
    reloads < 4
  );
  must(await old.locator(V2).count(), `a tab with v1 in it becomes v2 after the swap, at reload ${reloads}`);

  const { page: back } = await phone(context);
  await back.goto(`${stack.baseUrl}/v1/?${PLACE}`);
  await back.locator(V1).first().waitFor();
  must(true, 'v1 answers beside v2');
  await back.close();
  await context.setOffline(true);
  await old.reload();
  await old.locator(V2).waitFor();
  must(true, 'v2 opens without a signal');
  await context.close();
} finally {
  await browser.close();
  await stack.close();
  await rm(web, { recursive: true, force: true });
  await data.dispose();
}
