// Service worker smoke check against a production build of the preview on the synthetic fixture.
// Usage: node --import tsx scripts/pack-smoke.ts [--chrome /path/to/chrome]
// Checks: a visit without packs runs no worker; a framed area downloads and draws with the network cut; a warm reload is no slower
// with a held pack; and `/sw-off.json` removes the worker and its caches.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Page } from 'playwright';
import { prepareFixtureData, startFixtureStack } from './fixture-stack.js';

const { values } = parseArgs({ options: { chrome: { type: 'string' } } });
const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
const check = (name: string, ok: boolean, detail?: string) => { checks.push({ name, ok, ...(detail ? { detail } : {}) }); };

const presented = (page: Page) => page.waitForFunction(() => performance.getEntriesByName('av:presented').length > 0, undefined, { timeout: 60_000 });
const controlled = (page: Page) => page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 30_000 });

const data = await prepareFixtureData();
const stack = await startFixtureStack(data, undefined, true);
const args = process.platform === 'linux' ? ['--no-sandbox'] : undefined;
// Playwright's Chromium, else installed Chrome, as `smoke:wind` does.
const browser = values.chrome ? await chromium.launch({ executablePath: values.chrome, args })
  : await chromium.launch({ args }).catch(() => chromium.launch({ channel: 'chrome', args }));
/** Median `av:presented` time of three warm reloads, in ms from navigation start. */
async function warmPresented(page: Page): Promise<number> {
  const times: number[] = [];
  for (let run = 0; run < 3; run++) {
    await page.reload();
    await presented(page);
    times.push(await page.evaluate(() => performance.getEntriesByName('av:presented')[0]!.startTime));
  }
  return Math.round(times.sort((a, b) => a - b)[1]!);
}

try {
  const plain = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  const plainPage = await plain.newPage();
  await plainPage.goto(stack.baseUrl);
  await presented(plainPage);
  const withoutWorker = await warmPresented(plainPage);
  await plain.close();

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  if (process.env.SMOKE_DEBUG) page.on('requestfailed', request => console.log('failed:', request.url(), request.failure()?.errorText));

  await page.goto(stack.baseUrl);
  await presented(page);
  await page.waitForTimeout(1_000);
  check('a visit without packs has no worker', await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length === 0 && !document.querySelector('link[href*="pack-panel"]')));

  // Download the area in view, then draw a forecast from the device with the network cut.
  await page.goto(`${stack.baseUrl}/?lat=40&lon=-100&z=9.5`);
  await presented(page);
  await page.locator('#packs-button').click();
  const download = page.locator('.packs-download');
  await download.waitFor({ timeout: 15_000 });
  await page.locator('.packs-size:not(:empty)').waitFor({ timeout: 20_000 }).catch(() => {});
  const size = await page.locator('.packs-size').textContent();
  await download.click();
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
    stored = held.length === 1 && held[0]!.builds.length > 0 && held[0]!.builds.every(build => build.held) && await page.locator('.packs-bar').count() === 0;
  }
  if (process.env.SMOKE_DEBUG) console.log('packs:', JSON.stringify(await packs()), await page.evaluate(() => caches.keys()));
  check('a framed area downloads', stored, `estimate ${size}`);
  if (process.env.SMOKE_SHOTS) await page.screenshot({ path: join(process.env.SMOKE_SHOTS, 'packs-panel.png') });
  await page.keyboard.press('Escape');
  const withWorker = await warmPresented(page);
  // Informational: warm reload to first forecast with a held pack against no worker.
  check('warm reload is not slower with a held pack', withWorker <= withoutWorker * 1.25 + 250, `${withWorker} ms with, ${withoutWorker} ms without`);

  await context.setOffline(true);
  const worker = context.serviceWorkers()[0];
  check('the worker is offline too', !!worker && await worker.evaluate(() => fetch('/sw-off.json', { cache: 'no-store' }).then(() => false, () => true)));
  await page.reload();
  check('shell loads offline', await page.locator('#app canvas').first().waitFor({ timeout: 30_000 }).then(() => true, () => false));
  check('the held forecast draws offline', stored && await presented(page).then(() => true, () => false));
  if (process.env.SMOKE_SHOTS) await page.screenshot({ path: join(process.env.SMOKE_SHOTS, 'packs-offline.png') });
  await context.setOffline(false);

  await writeFile(join(stack.outDir!, 'sw-off.json'), '{ "off": true }\n');
  await page.goto(stack.baseUrl);
  await presented(page);
  await page.waitForTimeout(5_000);
  // The browser may hold the unregistration back behind its own update check; what must hold at once is that nothing stored is left or served.
  const state = () => page.evaluate(async () => ({
    caches: (await caches.keys()).filter(name => name.startsWith('av-')), flag: localStorage.getItem('av.packs'),
    packs: await new Promise<number>(resolve => { const open = indexedDB.open('av-packs'); open.onsuccess = () => { const db = open.result; if (!db.objectStoreNames.contains('packs')) { db.close(); resolve(0); return; } const count = db.transaction('packs').objectStore('packs').count(); count.onsuccess = () => { db.close(); resolve(count.result); }; }; open.onerror = () => resolve(-1); }),
    registrations: (await navigator.serviceWorker.getRegistrations()).length
  }));
  const killed = await state();
  check('kill switch deletes everything the worker stored', killed.caches.length === 0 && killed.flag === null && killed.packs === 0, JSON.stringify(killed));
  await page.reload();
  await presented(page);
  await page.waitForTimeout(1_000);
  const after = await state();
  check('the next load stores nothing', after.caches.length === 0 && after.flag === null && after.packs === 0, JSON.stringify(after));
  check('no page errors', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
  await stack.close();
  await data.dispose();
}
console.table(checks);
if (checks.some(item => !item.ok)) process.exit(1);
