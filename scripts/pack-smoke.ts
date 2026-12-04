// Service worker smoke check against a production build of the preview on the synthetic fixture.
// Usage: node --import tsx scripts/pack-smoke.ts [--chrome /path/to/chrome]
// Checks: the shell loads with the network cut, a warm reload is no slower with the worker, and `/sw-off.json` removes the worker and its caches.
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
  if (process.env.SMOKE_DEBUG) page.on('console', message => console.log('console:', message.text()));

  await page.goto(stack.baseUrl);
  await presented(page);
  check('worker controls the first visit', await controlled(page).then(() => true, () => false));
  const withWorker = await warmPresented(page);
  // Informational: warm reload to first forecast with and without the worker.
  check('warm reload is not slower with the worker', withWorker <= withoutWorker * 1.25 + 250, `${withWorker} ms with, ${withoutWorker} ms without`);

  await context.setOffline(true);
  const worker = context.serviceWorkers()[0];
  check('the worker is offline too', !!worker && await worker.evaluate(() => fetch('/sw-off.json', { cache: 'no-store' }).then(() => false, () => true)));
  await page.reload();
  check('shell loads offline', await page.locator('#app canvas').first().waitFor({ timeout: 30_000 }).then(() => true, () => false));
  await context.setOffline(false);

  await writeFile(join(stack.outDir!, 'sw-off.json'), '{ "off": true }\n');
  await page.reload();
  await presented(page);
  await page.waitForTimeout(5_000);
  const removed = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length === 0 && !(await caches.keys()).some(name => name.startsWith('av-')));
  check('kill switch removes the worker and its caches', removed);
  await page.reload();
  await presented(page);
  await page.waitForTimeout(1_000);
  const after = await page.evaluate(async () => ({ controlled: navigator.serviceWorker.controller !== null, registrations: (await navigator.serviceWorker.getRegistrations()).length }));
  check('the next load runs without a worker', !after.controlled && after.registrations === 0, JSON.stringify(after));
  check('no page errors', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
  await stack.close();
  await data.dispose();
}
console.table(checks);
if (checks.some(item => !item.ok)) process.exit(1);
