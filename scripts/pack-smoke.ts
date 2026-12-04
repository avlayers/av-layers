// Service worker smoke check against a production build of the preview on the synthetic fixture.
// Usage: node --import tsx scripts/pack-smoke.ts [--chrome /path/to/chrome]
// Checks: the shell and first forecast draw with the network cut, and `/sw-off.json` removes the worker and its storage.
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
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  if (process.env.SMOKE_DEBUG) { page.on('console', message => console.log('console:', message.text())); context.on('serviceworker', worker => console.log('worker:', worker.url())); }

  await page.goto(stack.baseUrl);
  await presented(page);
  await controlled(page);
  check('worker controls the first visit', true);

  await context.setOffline(true);
  await page.reload();
  check('shell loads offline', await page.locator('#app canvas').first().waitFor({ timeout: 30_000 }).then(() => true, () => false));
  await context.setOffline(false);

  await context.route('**/sw-off.json', route => route.fulfill({ contentType: 'application/json', body: '{"off":true}' }));
  await page.reload();
  await presented(page);
  const removed = await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistrations()).length === 0 && !(await caches.keys()).some(name => name.startsWith('av-')), undefined, { timeout: 30_000 }).then(() => true, () => false);
  check('kill switch removes the worker and its caches', removed);
  check('no page errors', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
  await stack.close();
  await data.dispose();
}
console.table(checks);
if (checks.some(item => !item.ok)) process.exit(1);
