// Resume smoke check: the preview on the synthetic fixture at a phone's size, touch and time zone.
// Usage: node --import tsx scripts/resume-smoke.ts [--chrome /path/to/chrome] [--wind] [--scrub]
// Checks: the time shown is the time in the link; an hour whose reads fail on the network shows the hour before, marked
// unavailable; once the browser is back online that hour loads without another tap. Phone layout is the compact-viewport
// smoke's, offline packs pack-smoke's. Other hosts (basemap, fonts, terrain) answer empty, so a run asks nothing of them.
import { HOUR_MS } from '@av/contracts/time';
import { parseArgs } from 'node:util';
import { chromium, type Page } from 'playwright';
import { parseScrubOptions } from './preview-scrub-marks.js';
import { runScrub, scrubHours } from './preview-scrub.js';
import { runTouchSmoke } from './touch-smoke.js';
import { runWindFeatureSmoke } from './wind-feature-smoke.js';
import { prepareFixtureData, startFixtureStack } from './fixture-stack.js';

const { values } = parseArgs({ options: { chrome: { type: 'string' }, wind: { type: 'boolean' }, scrub: { type: 'boolean' } } });
const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
const check = (name: string, ok: boolean, detail?: string) => { checks.push({ name, ok, ...(detail ? { detail } : {}) }); };

/** The UTC time the readout states, as `HH:MM`, and the readout's text. */
const readout = (page: Page) => page.locator('#clock .ck-read').innerText().then(text => ({ text: text.replaceAll('\n', ' '), utc: /\b(\d\d:\d\d)Z\b/.exec(text)?.[1] }));
const linkUtc = (page: Page) => new URL(page.url()).searchParams.get('t')?.slice(11, 16);
/** Waits up to `ms` for `test`, polling. */
async function eventually(test: () => Promise<boolean>, ms = 15_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(done => setTimeout(done, 250))) if (await test()) return true;
  return test();
}

const scrub = values.scrub ? parseScrubOptions(['--fixture', '--profile', 'full', '--steps', '2', '--fast', '2']) : null;
const data = await prepareFixtureData(scrub ? { frameHours: scrubHours(scrub) } : {});
const stack = await startFixtureStack(data);
const args = process.platform === 'linux' ? ['--no-sandbox'] : undefined;
const browser = values.chrome ? await chromium.launch({ executablePath: values.chrome, args })
  : await chromium.launch({ args }).catch(() => chromium.launch({ channel: 'chrome', args }));
try {
  if (values.wind) {
    const wind = await runWindFeatureSmoke({ baseUrl: stack.baseUrl }, browser);
    if (!wind.ok) throw new Error('Wind smoke failed');
  }
  await runTouchSmoke(browser, stack.baseUrl, stack.apiUrl);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', timezoneId: 'America/Denver' });
  await context.route(url => !url.href.startsWith(stack.baseUrl) && !url.href.startsWith(stack.apiUrl), route => route.fulfill({ status: 200, contentType: 'application/x-protobuf', body: '' }));
  // The fixture's run is the current hour; its second hour's map reads, and the shared data layout, fail as a lost
  // connection until `offline` is cleared. Failing the layout too keeps the retry on the reads that failed.
  const second = new Date((Math.floor(data.now / HOUR_MS) + 2) * HOUR_MS), secondUtc = second.toISOString().slice(11, 16);
  let offline = true;
  await context.route(url => url.href.startsWith(`${stack.apiUrl}/`) && /\/data\/f002\b|\/data-layout$/.test(url.pathname), route => offline ? route.abort('internetdisconnected') : route.fallback());
  const page = await context.newPage(), errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // The scrub fixture is longer. Start on its first hour so the next tap still requests f002.
  const start = scrub ? `&t=${encodeURIComponent(data.frames[0]!.validTime)}` : '';
  await page.goto(`${stack.baseUrl}/?lat=40&lon=-100&z=7${start}`);
  await page.waitForFunction(() => performance.getEntriesByName('av:presented').length > 0, undefined, { timeout: 60_000 });

  const first = await readout(page);
  const linkTime = () => Date.parse(new URL(page.url()).searchParams.get('t') ?? '');
  // The map clock names the weekday only when the drawn hour and the requested hour fall on different local dates.
  const timeZone = 'America/Chicago', day = new Intl.DateTimeFormat('en-US', { timeZone });
  const label = (ms: number) => new Intl.DateTimeFormat('en-GB', {
    timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    weekday: day.format(ms) === day.format(second) ? undefined : 'short'
  }).format(ms);
  // Either the opening hour or the hour we stepped through may stay drawn.
  const drawn = [linkTime(), second.getTime() - HOUR_MS].map(label);
  check('the readout shows the linked time', !!first.utc && first.utc === linkUtc(page), `${first.text} | t=${linkUtc(page)}`);
  // The Clock steps an hour with the arrow keys.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); // The focused map takes arrow keys as pans.
  for (let step = 0; step < 4 && linkTime() !== second.getTime(); step++) {
    const before = linkTime();
    await page.keyboard.press(before < second.getTime() ? 'ArrowRight' : 'ArrowLeft');
    await eventually(async () => linkTime() !== before, 3_000);
  }
  const failed = await eventually(async () => (await page.locator('#tile-error').innerText()).includes('Couldn\'t load this time'));
  const held = await readout(page);
  check('a failed hour keeps the hour before on screen, marked unavailable', failed && drawn.some(time => held.text.includes(`Showing ${time} · unavailable`)) && !held.text.includes('No forecast') && linkUtc(page) === secondUtc, held.text);
  offline = false;
  await context.setOffline(true); await context.setOffline(false); // The browser's `online` event.
  const resumed = await eventually(async () => (await readout(page)).utc === secondUtc && !(await page.locator('#tile-error').innerText()));
  check('the failed hour loads once the network is back, without another tap', resumed, (await readout(page)).text);

  check('no page errors', errors.length === 0, errors.join(' | '));
  if (scrub && checks.every(item => item.ok)) {
    await context.close();
    await runScrub(scrub, { data, baseUrl: stack.baseUrl });
  }
} finally {
  await browser.close().catch(() => {});
  await stack.close();
  await data.dispose();
}

for (const { name, ok, detail } of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? `: ${detail}` : ''}`);
if (checks.some(item => !item.ok)) process.exit(1);
