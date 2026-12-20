import assert from 'node:assert/strict';
import type { CDPSession, Page } from 'playwright';
import { MISSED_TARGETS } from './touch-targets.js';

async function targets(page: Page) {
  assert.deepEqual(await page.evaluate<string[]>(MISSED_TARGETS), []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal overflow');
}

export async function touchDrag(cdp: CDPSession, x0: number, y0: number, x1: number, y1: number, steps = 8) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0, id: 1 }] });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, id: 1 }],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function touchPinch(cdp: CDPSession, cx: number, cy: number, half0: number, half1: number, steps = 6) {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: cx - half0, y: cy, id: 1 }, { x: cx + half0, y: cy, id: 2 }],
  });
  for (let i = 1; i <= steps; i++) {
    const half = half0 + (half1 - half0) * (i / steps);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: cx - half, y: cy, id: 1 }, { x: cx + half, y: cy, id: 2 }],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function touchTap(cdp: CDPSession, x: number, y: number) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function waitFrames(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/** Real CDP touch checks on `.launch-page` charts (#1035): vertical scroll, sideways scrub, tap, and 1d/3d pinch. */
async function checkLaunchTouch(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const scroller = page.locator('.launch-page');
    const scrollTop = () => scroller.evaluate(el => el.scrollTop);
    const centerInView = async (selector: string) => {
      const loc = page.locator(selector);
      await loc.waitFor();
      await loc.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await waitFrames(page);
      const box = await loc.boundingBox();
      assert.ok(box && box.width > 40 && box.height > 40, `missing layout box for ${selector}`);
      return box;
    };

    // 1. Vertical swipe starting on Windgram scrolls .launch-page without pinning the cursor.
    await page.keyboard.press('Escape');
    const wgBox = await centerInView('.av-windgram-host svg.windgram');
    const wgScrollBefore = await scrollTop();
    await touchDrag(cdp, wgBox.x + wgBox.width * 0.5, wgBox.y + wgBox.height * 0.7, wgBox.x + wgBox.width * 0.5, wgBox.y + wgBox.height * 0.2);
    await waitFrames(page);
    assert.ok(await scrollTop() > wgScrollBefore + 20, `vertical swipe on Windgram did not scroll .launch-page (${wgScrollBefore} -> ${await scrollTop()})`);
    assert.equal(await page.locator('.av-windgram-host [data-windgram-cursor]').getAttribute('visibility'), 'hidden');

    // 2. Vertical swipe starting on Meteogram scrolls .launch-page.
    const mgBox = await centerInView('.av-windgram-meteogram svg.windgram');
    const mgScrollBefore = await scrollTop();
    await touchDrag(cdp, mgBox.x + mgBox.width * 0.5, mgBox.y + mgBox.height * 0.7, mgBox.x + mgBox.width * 0.5, mgBox.y + mgBox.height * 0.2);
    await waitFrames(page);
    assert.ok(await scrollTop() > mgScrollBefore + 20, `vertical swipe on Meteogram did not scroll .launch-page (${mgScrollBefore} -> ${await scrollTop()})`);

    // 3. Tap on Sounding shows its reading; vertical swipe over Sounding scrolls .launch-page and leaves reading unchanged.
    const sndBox = await centerInView('.launch-sounding-host svg.windgram');
    const sndRead = page.locator('.launch-sounding-read');
    const sndCursor = page.locator('.launch-sounding-host [data-sounding-cursor]');
    const sndBeforeTap = await sndCursor.getAttribute('transform');
    await touchTap(cdp, sndBox.x + sndBox.width * 0.5, sndBox.y + sndBox.height * 0.28);
    await waitFrames(page);
    const sndAfterTap = await sndCursor.getAttribute('transform');
    const sndReadAfterTap = await sndRead.textContent();
    assert.notEqual(sndAfterTap, sndBeforeTap, 'tap on Sounding did not move cursor');
    assert.ok(sndReadAfterTap && sndReadAfterTap.trim().length > 0, 'tap on Sounding showed empty reading');

    const sndScrollBefore = await scrollTop();
    await touchDrag(cdp, sndBox.x + sndBox.width * 0.5, sndBox.y + sndBox.height * 0.25, sndBox.x + sndBox.width * 0.5, sndBox.y + sndBox.height * 0.75);
    await waitFrames(page);
    assert.ok(await scrollTop() < sndScrollBefore - 20, `vertical swipe on Sounding did not scroll .launch-page (${sndScrollBefore} -> ${await scrollTop()})`);
    assert.equal(await sndCursor.getAttribute('transform'), sndAfterTap, 'vertical swipe over Sounding moved cursor');
    assert.equal(await sndRead.textContent(), sndReadAfterTap, 'vertical swipe over Sounding changed reading');

    // 4. Sideways drag on Windgram moves the hour; tap pins a height.
    await page.getByRole('slider', { name: 'Hour' }).press('Home');
    await waitFrames(page);
    const wgBox2 = await centerInView('.av-windgram-host svg.windgram');
    const hourBefore = await page.locator('.launch-dock-hour').innerText();
    const selBox = await page.locator('.av-windgram-host [data-selected-hour]').boundingBox();
    assert.ok(selBox, 'missing [data-selected-hour] box');
    const startX = selBox.x + selBox.width / 2;
    const targetX = Math.min(wgBox2.x + wgBox2.width - 16, startX + Math.max(selBox.width * 2, 60));
    await touchDrag(cdp, startX, wgBox2.y + wgBox2.height * 0.5, targetX, wgBox2.y + wgBox2.height * 0.5);
    await waitFrames(page);
    assert.notEqual(await page.locator('.launch-dock-hour').innerText(), hourBefore, 'sideways drag on Windgram did not change hour');

    await page.locator('.av-windgram-host').press('Escape');
    assert.equal(await page.locator('.av-windgram-host [data-windgram-cursor]').getAttribute('visibility'), 'hidden');
    await touchTap(cdp, startX, wgBox2.y + wgBox2.height * 0.45);
    await waitFrames(page);
    assert.equal(await page.locator('.av-windgram-host [data-windgram-cursor]').getAttribute('visibility'), 'visible', 'tap on Windgram did not pin height');

    // 5. Two-finger spread/pinch on Windgram switches 1d/3d.
    const btn1d = page.locator('[aria-label="Forecast span"] button', { hasText: '1d' });
    const btn3d = page.locator('[aria-label="Forecast span"] button', { hasText: '3d' });
    if (await page.locator('.av-windgram-host [data-windgram-day]').count() > 0) {
      const wgBox3 = await centerInView('.av-windgram-host svg.windgram');
      await touchPinch(cdp, wgBox3.x + wgBox3.width * 0.5, wgBox3.y + wgBox3.height * 0.5, 25, 110);
      await page.waitForFunction(() => document.querySelector('[aria-label="Forecast span"] button[aria-pressed="true"]')?.textContent === '1d');
      assert.equal(await btn1d.getAttribute('aria-pressed'), 'true');
    } else if (await btn1d.getAttribute('aria-pressed') !== 'true') {
      await btn1d.click();
      await waitFrames(page);
    }
    const wgBox4 = await centerInView('.av-windgram-host svg.windgram');
    await touchPinch(cdp, wgBox4.x + wgBox4.width * 0.5, wgBox4.y + wgBox4.height * 0.5, 110, 25);
    await page.waitForFunction(() => document.querySelector('[aria-label="Forecast span"] button[aria-pressed="true"]')?.textContent === '3d');
    assert.equal(await btn3d.getAttribute('aria-pressed'), 'true');

    await waitFrames(page);
    if (await page.locator('.av-windgram-host [data-windgram-day]').count() > 0) {
      const wgBox5 = await centerInView('.av-windgram-host svg.windgram');
      await touchPinch(cdp, wgBox5.x + wgBox5.width * 0.5, wgBox5.y + wgBox5.height * 0.5, 25, 110);
      await page.waitForFunction(() => document.querySelector('[aria-label="Forecast span"] button[aria-pressed="true"]')?.textContent === '1d');
      assert.equal(await btn1d.getAttribute('aria-pressed'), 'true');
    }
  } finally {
    await cdp.detach();
  }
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
  const terrain = page.getByLabel('Terrain', { exact: true });
  await terrain.click();
  const model = page.locator('#launch-terrain .term-tip-trigger');
  assert.ok(await model.evaluate(el => el.scrollWidth <= el.clientWidth), 'Model ground overlaps the MSL value');
  await terrain.click();
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await checkLaunchTouch(page);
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
