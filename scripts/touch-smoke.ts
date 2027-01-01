import assert from 'node:assert/strict';
import type { Browser, Page } from 'playwright';
import { MISSED_TARGETS } from './touch-targets.js';

/** A sibling in the same group, a covered centre and a clipped ancestor all count as misses. */
async function verifyProbe(page: Page) {
  await page.setContent(`
    <style>section { display:flex; margin:32px } button { border:0; width:44px; height:44px }</style>
    <section role="group"><button id="narrow" style="width:30px"></button><button id="other"></button></section>
    <section><button id="covered"></button><button id="front" style="position:absolute"></button></section>
    <section style="overflow:hidden; height:36px"><button id="clip" style="margin-top:-8px"></button></section>
    <section><button id="left"></button><button id="right"></button></section>
    <section><button id="grip" style="padding:0"><i style="display:block;height:44px"></i></button></section>`);
  const misses = await page.evaluate<string[]>(MISSED_TARGETS);
  assert.ok(misses.includes('#narrow right → #other'));
  assert.ok(misses.includes('#covered centre → #front'));
  assert.ok(misses.some(miss => miss.startsWith('#clip up')));
  assert.ok(!misses.some(miss => /^#(left|right|grip) /.test(miss)));
}

async function targets(page: Page, state: string) {
  await page.evaluate(() => document.fonts.ready);
  const misses = await page.evaluate<string[]>(MISSED_TARGETS);
  assert.deepEqual(misses, [], `${page.viewportSize()?.width} px ${state}: ${misses.join(', ')}`);
}

async function tap(page: Page, selector: string, dx = 0, dy = 0) {
  const box = await page.locator(selector).boundingBox();
  assert.ok(box, selector);
  await page.touchscreen.tap(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy);
}

/** Exercise the short, still-selectable AGL reading before the point forecast arrives. */
async function pendingPoint(page: Page, api: string, x: number, y: number) {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const forecast = `${api}/**`;
  await page.route(forecast, async route => { await pending; await route.continue(); });
  try {
    await page.touchscreen.tap(x, y);
    const button = '#point-summary .ceiling-button';
    await page.locator(button).waitFor();
    await targets(page, 'pending summary');
    for (const [dx, dy] of [[0, 20], [-20, 0]]) {
      const next = await page.locator(button).getAttribute('title');
      await tap(page, button, dx, dy);
      assert.equal(await page.locator(`${button} .point-ref`).innerText(), next);
    }
  } finally {
    release();
    await page.unroute(forecast);
  }
}

async function phone(page: Page, closeEdge: number) {
  const grip = '.sh-place > .sh-grip';
  const site = () => new URL(page.url()).searchParams.get('site');
  await page.waitForURL(url => url.searchParams.has('site'));
  const selected = site();
  assert.ok(selected);
  await tap(page, grip, 0, -20);
  await page.locator('.sh-bottom[data-place="detail"]').waitFor();
  assert.equal(site(), selected, 'grip changed the selected point');
  await targets(page, 'Windgram');
  await tap(page, grip, 0, 20);
  await page.locator('.sh-bottom[data-place="glance"]').waitFor();
  await tap(page, grip);
  await page.locator('.sh-bottom[data-place="detail"]').waitFor();

  await page.evaluate(() => {
    navigator.share = async ({ url }: ShareData = {}) => { performance.mark('shared', { detail: url }); };
  });
  for (const edge of [-20, 0, 20]) {
    await tap(page, '#point-info-trigger', edge);
    await page.locator('#point-settings[open]').waitFor();
    await tap(page, '#point-info-trigger', -edge);
    await page.locator('#point-settings[open]').waitFor({ state: 'detached' });

    const saved = await page.locator('#point-card-save').getAttribute('aria-pressed');
    await tap(page, '#point-card-save', edge);
    await page.locator(`#point-card-save[aria-pressed="${saved !== 'true'}"]`).waitFor();
    await tap(page, '#point-card-share', edge);
    const shared = await page.evaluate(() => {
      const [entry] = performance.getEntriesByName('shared');
      performance.clearMarks('shared');
      return entry instanceof PerformanceMark ? entry.detail : null;
    });
    assert.ok(typeof shared === 'string', 'Share did not send a URL');
    assert.equal(new URL(shared).searchParams.get('site'), selected);

    await tap(page, '#point-card-full', edge);
    await page.locator('#point-card[data-wg-fit]').waitFor();
    await targets(page, 'full screen');
    await tap(page, '#point-card-full', -edge);
    for (const view of ['sounding', 'meteogram', 'windgram']) {
      const button = `.wg-view-btn[data-point-view="${view}"]`;
      await tap(page, button, edge);
      await page.locator(`${button}[aria-pressed="true"]`).waitFor();
    }
    assert.equal(site(), selected);
  }
  await tap(page, '#point-card-close', closeEdge);
  await page.locator('.sh-bottom[data-place]').waitFor({ state: 'detached' });
}

/** Simultaneous notices exercise the scroll limit even when the fixture raises none. */
async function notices(page: Page) {
  await page.evaluate(() => {
    for (const toast of document.querySelectorAll<HTMLElement>('#toasts .toast')) {
      toast.hidden = false;
      const text = toast.querySelector('.toast-text');
      if (text && !text.textContent) text.textContent = 'Sample notice';
    }
  });
  await targets(page, 'notices');
  await page.getByRole('button', { name: 'Reload', exact: true }).scrollIntoViewIfNeeded();
  await targets(page, 'Reload');
}

/** Exercise the production controls with real touch events on the local forecast. */
export async function runTouchSmoke(browser: Browser, base: string, api: string) {
  for (const { width, height, closeEdge, theme } of [
    { width: 375, height: 548, closeEdge: 0 },
    { width: 390, height: 844, closeEdge: 20 },
    { width: 360, height: 780, closeEdge: -20, theme: 'slate' },
    { width: 320, height: 640, closeEdge: 0 },
    { width: 480, height: 320 },
    { width: 700, height: 844 },
    { width: 844, height: 390 },
    { width: 1400, height: 860 }
  ]) {
    const touch = width < 1000;
    const page = await browser.newPage({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: 'reduce' });
    try {
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route(url => !url.href.startsWith(base) && !url.href.startsWith(api), route => route.fulfill({ status: 200, contentType: 'application/x-protobuf', body: '' }));
      if (width === 375) await verifyProbe(page);
      await page.goto(`${base}/?lat=40&lon=-100&z=4.5&theme=${theme ?? 'stone'}`);
      await page.waitForFunction(() => performance.getEntriesByName('av:presented').length);
      // The attribution panel opens over Settings on short landscape screens.
      if (width === 480) await page.locator('.maplibregl-compact-show').waitFor({ state: 'hidden' });
      await targets(page, 'idle');
      if (width === 390) {
        await page.locator('#layers-open').tap();
        await page.locator('#layers-sheet').waitFor();
        await targets(page, 'Layers');
        await page.locator('#layers-sheet .layers-tile[aria-pressed="true"]').tap();
        await page.locator('#key-sheet').waitFor();
        await targets(page, 'Key');
        await page.keyboard.press('Escape');
        await page.locator('#key-sheet').waitFor({ state: 'detached' });
      }
      // Select open map above the dock on short screens.
      if (width === 375) await pendingPoint(page, api, width / 2, height / 2);
      else if (touch) await page.touchscreen.tap(width / 2, height === 320 ? 125 : height / 2);
      else await page.mouse.click(width / 2, height / 2);
      await page.locator('#point-card[aria-busy="false"] .av-point-series').first().waitFor({ state: 'attached' });
      await targets(page, 'summary');
      if (closeEdge !== undefined) {
        await phone(page, closeEdge);
        if (width === 375) await notices(page);
      } else if (width === 480) {
        await tap(page, '.sh-place > .sh-grip', 0, -20);
        await page.locator('.sh-bottom[data-place="detail"]').waitFor();
        await targets(page, 'landscape Windgram');
        await tap(page, '.sh-place > .sh-grip');
        const route = '.point-actions [data-point-action="route"]';
        await page.locator(route).scrollIntoViewIfNeeded();
        await targets(page, 'scrolled summary');
        await tap(page, route, 0, 20);
        await page.locator('#app[data-route]').waitFor();
      } else if (touch) {
        await tap(page, '.point-actions [data-point-action="route"]', 0, -21.5);
        await page.locator('#app[data-route]').waitFor();
      }
      assert.deepEqual(errors, []);
      console.log(`PASS ${width}×${height} point targets`);
    } finally { await page.close(); }
  }
}
