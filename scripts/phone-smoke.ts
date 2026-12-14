// Phone smoke check: the preview on the synthetic fixture at a phone's size, touch and time zone.
// Usage: node --import tsx scripts/phone-smoke.ts [--chrome /path/to/chrome]
// Checks: the time shown is the time in the link; an hour whose reads fail on the network shows the hour before, marked
// unavailable; once the network is back that hour loads without another tap; the route planner opens on the phone and
// its download menu fits the screen. Other hosts (basemap, fonts, terrain) answer empty, so a run asks nothing of them.
import { parseArgs } from 'node:util';
import { chromium, type Page } from 'playwright';
import { prepareFixtureData, startFixtureStack } from './fixture-stack.js';

const { values } = parseArgs({ options: { chrome: { type: 'string' } } });
const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
const check = (name: string, ok: boolean, detail?: string) => { checks.push({ name, ok, ...(detail ? { detail } : {}) }); };

/** The UTC time the readout states, as `HH:MM`, and the readout's text. */
const readout = (page: Page) => page.locator('#compact-timeline').innerText().then(text => ({ text: text.split('\n').slice(0, 3).join(' '), utc: /\((\d\d:\d\d) UTC\)/.exec(text)?.[1] }));
const linkUtc = (page: Page) => new URL(page.url()).searchParams.get('t')?.slice(11, 16);
/** Waits up to `ms` for `test`, polling. */
async function eventually(test: () => Promise<boolean>, ms = 15_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(done => setTimeout(done, 250))) if (await test()) return true;
  return test();
}

const data = await prepareFixtureData();
const stack = await startFixtureStack(data);
const args = process.platform === 'linux' ? ['--no-sandbox'] : undefined;
const browser = values.chrome ? await chromium.launch({ executablePath: values.chrome, args })
  : await chromium.launch({ args }).catch(() => chromium.launch({ channel: 'chrome', args }));
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', timezoneId: 'America/Denver' });
  await context.route(url => !url.href.startsWith(stack.baseUrl) && !url.href.startsWith(stack.apiUrl), route => route.fulfill({ status: 200, contentType: 'application/x-protobuf', body: '' }));
  // The second hour's map reads fail as a lost connection until `offline` is cleared.
  let offline = true;
  await context.route(url => url.href.startsWith(`${stack.apiUrl}/`) && /\/data\/f002\b/.test(url.pathname), route => offline ? route.abort('internetdisconnected') : route.fallback());
  const page = await context.newPage(), errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${stack.baseUrl}/?lat=40&lon=-100&z=7`);
  await page.waitForFunction(() => performance.getEntriesByName('av:presented').length > 0, undefined, { timeout: 60_000 });

  const first = await readout(page);
  check('the readout shows the linked time', !!first.utc && first.utc === linkUtc(page), `${first.text} | t=${linkUtc(page)}`);
  await page.locator('#compact-timeline').getByText('02', { exact: true }).tap();
  const failed = await eventually(async () => (await page.locator('#tile-error').innerText()).includes('Couldn\'t load this time'));
  const held = await readout(page);
  check('a failed hour keeps the hour before on screen, marked unavailable', failed && held.text.includes('unavailable') && linkUtc(page) === '08:00', held.text);
  offline = false;
  await context.setOffline(true); await context.setOffline(false); // The browser's `online` event.
  const resumed = await eventually(async () => (await readout(page)).utc === '08:00' && !(await page.locator('#tile-error').innerText()));
  check('the failed hour loads once the network is back, without another tap', resumed, (await readout(page)).text);

  await page.locator('#route-button').tap();
  const route = await page.waitForSelector('[data-route]', { timeout: 15_000 }).then(() => true, () => false);
  const download = route ? await page.locator('summary[aria-label="Download or share"]').boundingBox() : null;
  check('the route planner opens with its download menu on screen', !!download && download.x >= 0 && download.y >= 0 && download.x + download.width <= 390 && download.y + download.height <= 844,
    JSON.stringify(download));
  check('no page errors', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close().catch(() => {});
  await stack.close();
  await data.dispose();
}

for (const { name, ok, detail } of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? `: ${detail}` : ''}`);
if (checks.some(item => !item.ok)) process.exit(1);
