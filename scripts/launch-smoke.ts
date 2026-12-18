import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { MISSED_TARGETS } from './touch-targets.js';

async function targets(page: Page) {
  assert.deepEqual(await page.evaluate<string[]>(MISSED_TARGETS), []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal overflow');
}

async function forecast(page: Page) {
  const slider = page.getByRole('slider', { name: 'Hour' });
  const days = page.locator('.launch-day-btn');
  const windgram = page.locator('.av-windgram-host [data-selected-hour]');
  await days.nth(1).waitFor();
  await days.first().click();
  await page.locator('.launch-dock-track [aria-valuemax="1"]').waitFor();
  await windgram.waitFor();
  await targets(page);

  const hour = async () => {
    const stamp = await page.locator('.launch-dock-hour').innerText();
    assert.equal(await slider.getAttribute('aria-valuetext'), stamp.split(' ')[1]);
    await page.locator('.wg-mg-pill-label').filter({ hasText: stamp }).waitFor();
    await page.getByRole('img', { name: `Sounding, ${stamp}`, exact: true }).waitFor();
    return stamp;
  };
  await slider.press('Home');
  const first = await hour();
  const x = await windgram.getAttribute('x');
  assert.ok(x);
  if (await page.evaluate(() => navigator.maxTouchPoints)) await slider.locator('[data-selected] + .point-day-cell').tap();
  else await slider.press('ArrowRight');
  const second = await hour();
  assert.notEqual(second, first);
  await page.locator(`.av-windgram-host [data-selected-hour]:not([x="${x}"])`).waitFor();
  const previous = await windgram.elementHandle();
  await days.nth(1).click();
  await page.waitForFunction(node => !node.isConnected, previous);
  await windgram.waitFor();
  assert.equal(await days.nth(1).getAttribute('aria-pressed'), 'true');
  assert.notEqual((await hour()).split(' ')[0], second.split(' ')[0]);

  for (const selector of ['#launch-wg-heading', '#launch-mg-heading', '#launch-snd-heading', '.launch-models-host', '.launch-nearby-grid']) {
    await page.locator(selector).evaluate(element => element.scrollIntoView({ block: 'center' }));
    await targets(page);
  }
}

/** Navigate the shipped catalog inside the fixture's GFS footprint. */
export async function checkLaunches(page: Page, base: string) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' || message.text().includes('Content Security Policy')) errors.push(message.text());
  });
  const response = await page.goto(`${base}/launches`);
  assert.ok(await response?.headerValue('content-security-policy'));
  await page.getByLabel('Country', { exact: true }).selectOption('MX');
  await page.locator('.launches-region-pill').filter({ hasText: 'Jalisco' }).click();
  const cards = page.locator('.launch-card-link');
  await cards.nth(1).waitFor();
  assert.equal(await page.locator('[data-directory-group]').count(), 1);
  await targets(page);
  await page.getByRole('searchbox').fill('Yelapa Tapita');
  await cards.nth(1).waitFor({ state: 'detached' });
  await targets(page);
  await cards.click();
  await page.waitForURL('**/launches/mx-jalisco-yelapa-tapita*');
  await forecast(page);
  await page.goto(`${base}/launches/@20.50000,-105.40000?model=gfs`);
  await forecast(page);
  assert.deepEqual(errors, []);
}

/** At Chrome's 1.3 font scale on a 412×660 phone (317×508) the dial and its tiles open above the dock; at 200% (206×330) nothing scrolls sideways (#1064). */
export async function checkLaunchLargeText(page: Page, url: string) {
  await page.goto(url);
  await page.locator('.launch-day-btn').first().waitFor();
  await page.locator('.launch-kpi-grid').waitFor();
  const layout = await page.evaluate(() => ({
    dock: document.querySelector('.launch-time-dock')!.getBoundingClientRect().top,
    dial: document.querySelector('.launch-compass-wrap')!.getBoundingClientRect().bottom,
    tiles: document.querySelector('.launch-kpi-grid')!.getBoundingClientRect().bottom,
    wide: document.documentElement.scrollWidth - innerWidth
  }));
  assert.ok(layout.wide <= 0, `horizontal overflow ${layout.wide} px`);
  if (page.viewportSize()!.width > 300) assert.ok(Math.max(layout.dial, layout.tiles) <= layout.dock, `dial or tiles under the dock: ${JSON.stringify(layout)}`);
}
