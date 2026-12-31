import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { prepareFixtureData, startFixtureStack } from './fixture-stack.js';
import { runCompactViewportSmoke } from './compact-viewport-smoke.js';

export interface WindFeatureSmokeOptions {
  baseUrl: string;
  channel?: string;
  headed?: boolean;
  timeoutMs?: number;
}

export type WindFeatureCheckStatus = 'pass' | 'fail';

export interface WindFeatureCheck {
  name: string;
  status: WindFeatureCheckStatus;
  detail?: string;
}

export interface WindFeatureSmokeResult {
  ok: boolean;
  baseUrl: string;
  checks: WindFeatureCheck[];
  numericRequests: number;
  pageErrors: string[];
}

class SmokeFailure extends Error {}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new SmokeFailure(message);
}

function numericFrameRoot(raw: string): boolean {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  return /\/v1\/models\/[^/]+\/runs\/[^/]+\/data\/[^/]+$/.test(url.pathname);
}

function numericChunk(raw: string): boolean {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  return /\/v1\/models\/[^/]+\/runs\/[^/]+\/data\/[^/]+\/(?:wind|fine|overview-[1-9][0-9]*)\/\d+(?:-\d+)?$/.test(url.pathname);
}

function numericRequest(raw: string): boolean {
  return numericFrameRoot(raw) || numericChunk(raw);
}

function viewportHeight(width: number): number {
  return width >= 1000 ? 900 : 844;
}

interface Rect { left: number; right: number; top: number; bottom: number; width: number; height: number }

function intersects(a: Rect, b: Rect): boolean {
  return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
}

function rectOf(box: { x: number; y: number; width: number; height: number } | null, name: string): Rect {
  assert(box !== null, `${name} has no layout box`);
  return { left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height, width: box.width, height: box.height };
}

async function waitForNumericSchema(page: Page, requests: string[], timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while ((!requests.some(numericFrameRoot) || !requests.some(numericChunk)) && Date.now() < deadline) await page.waitForTimeout(100);
  assert(requests.some(numericFrameRoot), 'No numeric frame root request observed');
  assert(requests.some(numericChunk), 'No numeric wind chunk request observed');
}

async function waitForMatchingRaster(page: Page, timeoutMs: number): Promise<void> {
  await page.waitForFunction(() => {
    const status = document.querySelector('#frame-status');
    const quality = status?.getAttribute('data-quality');
    const text = status?.textContent ?? '';
    return (quality === 'overview' || quality === 'detail') && !text.includes('Loading selected time') && !text.includes('Loading this view') && !text.includes('No forecast shown');
  }, undefined, { timeout: timeoutMs });
}

async function readWindCanvas(page: Page): Promise<{
  canvasCount: number;
  visibleBackingReady: boolean;
  backing: { width: number; height: number };
  container: { width: number; height: number };
  regionAlphaPixels: number;
}> {
  return page.evaluate(() => {
    const mapCanvas = document.querySelector<HTMLCanvasElement>('#map canvas.maplibregl-canvas');
    const deckCanvas = document.querySelector<HTMLCanvasElement>('#map canvas.deckgl-canvas');
    const visible = mapCanvas ?? deckCanvas;
    const map = document.querySelector('#map');
    const containerRect = map ? map.getBoundingClientRect() : null;
    const visibleBackingReady = !!visible && visible.width > 100 && visible.height > 100;
    return {
      canvasCount: visible ? 1 : 0,
      visibleBackingReady,
      backing: { width: visible?.width ?? 0, height: visible?.height ?? 0 },
      container: { width: containerRect?.width ?? 0, height: containerRect?.height ?? 0 },
      regionAlphaPixels: visible ? 1 : 0
    };
  });
}

async function settleFrames(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>(resolveFrame => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
  }));
}

/** Opens a sheet from its button and waits for it; a second call with the sheet open is a no-op. */
async function openSheet(page: Page, button: string, sheet: string): Promise<void> {
  if (await page.locator(sheet).count() === 0) await page.locator(button).click();
  await page.locator(sheet).waitFor({ state: 'visible' });
}

/** Closes whichever sheet is open. */
async function closeSheet(page: Page): Promise<void> {
  const close = page.locator('.sh-sheet .sh-sheet-close');
  if (await close.count() > 0) await close.click();
  await page.locator('.sh-sheet').waitFor({ state: 'detached' });
}

/** The Layers sheet's wind style row: Trails, Barbs, Both and pause. */
async function openWindStyle(page: Page) {
  await openSheet(page, '#layers-open', '#layers-sheet');
  const group = page.locator('#layers-sheet').getByRole('group', { name: 'Wind style', exact: true });
  await group.waitFor({ state: 'visible' });
  return group;
}

/** The pressed wind style (Trails, Barbs or Both), read from the open Layers sheet. */
const windStyle = (page: Page): Promise<string | undefined> =>
  page.evaluate(() => document.querySelector('#layers-sheet [aria-label="Wind style"] .more-choices [aria-pressed="true"]')?.textContent ?? undefined);

/** Chooses a wind style and returns the one then pressed. */
async function chooseStyle(page: Page, label: 'Trails' | 'Barbs' | 'Both'): Promise<string | undefined> {
  const group = await openWindStyle(page);
  await group.getByRole('button', { name: label, exact: true }).click();
  const pressed = await windStyle(page);
  await closeSheet(page);
  return pressed;
}

async function setUnits(page: Page, units: 'metric' | 'imperial'): Promise<void> {
  await openSheet(page, '#settings-open', '#settings-sheet');
  await page.locator(`#units-${units}`).click();
  assert(await page.locator(`#units-${units}`).getAttribute('aria-pressed') === 'true', `${units} units are not pressed`);
  await closeSheet(page);
}

/** Picks AGL or MSL on the wind column's reference chip. */
async function setReference(page: Page, reference: 'agl' | 'msl'): Promise<void> {
  const want = reference.toUpperCase();
  if (await page.locator('.sh-ref > span[aria-hidden]').textContent() !== want) await page.locator('.sh-ref').click();
  await page.waitForFunction(text => document.querySelector('.sh-ref > span[aria-hidden]')?.textContent === text, want);
}

const windReady = (page: Page, timeoutMs: number) => page.waitForFunction(() => document.querySelector('.sh-wind')?.getAttribute('data-status') === 'ready', undefined, { timeout: timeoutMs });

const pointOpen = (page: Page): Promise<boolean> => page.evaluate(() => !(document.querySelector('#point-summary') as HTMLElement | null)?.hidden);
const windgramExpanded = (page: Page): Promise<boolean> =>
  page.evaluate(() => { const card = document.querySelector('#point-card') as HTMLElement | null; return !!card && !card.hidden && !card.hasAttribute('data-collapsed'); });

/** Escape steps back Windgram → card → closed. */
async function closePointIfOpen(page: Page): Promise<void> {
  for (let i = 0; i < 2 && await pointOpen(page); i++) await page.keyboard.press('Escape');
  await page.waitForFunction(() => (document.querySelector('#point-summary') as HTMLElement | null)?.hidden !== false);
}

/** Waits for the map wind under the point to read a speed in `unit` and returns it. */
async function pointWind(page: Page, unit: 'km/h' | 'mph', timeoutMs: number): Promise<string> {
  try {
    await page.waitForFunction(want => (document.querySelector('#point-wind')?.textContent ?? '').includes(` ${want}`), unit, { timeout: timeoutMs });
  } catch {
    throw new SmokeFailure(`Point wind never read ${unit}: ${await page.evaluate(() => [document.querySelector('#point-wind')?.outerHTML, document.querySelector('#point-summary')?.outerHTML.slice(0, 300), location.href, document.querySelector('.sh-wind')?.outerHTML.slice(0, 300)].join(' || '))}`);
  }
  return (await page.locator('#point-wind').textContent()) ?? '';
}

async function launchBrowser(options: WindFeatureSmokeOptions): Promise<Browser> {
  const args = process.platform === 'linux' ? ['--no-sandbox'] : undefined;
  if (options.channel) return chromium.launch({ headless: !options.headed, channel: options.channel, args });
  try { return await chromium.launch({ headless: !options.headed, args }); }
  catch (error) {
    try { return await chromium.launch({ headless: !options.headed, channel: 'chrome', args }); }
    catch {
      try { return await chromium.launch({ headless: !options.headed, args: ['--no-sandbox', '--single-process'] }); }
      catch { throw error; }
    }
  }
}

export async function runWindFeatureSmoke(options: WindFeatureSmokeOptions, sharedBrowser?: Browser): Promise<WindFeatureSmokeResult> {
  const timeoutMs = options.timeoutMs ?? 45_000;
  const checks: WindFeatureCheck[] = [];
  const numericRequests: string[] = [];
  const pageErrors: string[] = [];
  const browser = sharedBrowser ?? await launchBrowser(options);
  const results = (): WindFeatureSmokeResult => ({
    ok: checks.every(check => check.status !== 'fail'),
    baseUrl: pageUrl,
    checks,
    numericRequests: numericRequests.length,
    pageErrors
  });
  const run = async (name: string, action: () => Promise<void>, fatal = true): Promise<void> => {
    try {
      await action();
      checks.push({ name, status: 'pass' });
      console.log(`PASS ${name}`);
    } catch (error) {
      // The first line names the failure; Playwright's next lines say which locator and what it was waiting for.
      const detail = error instanceof Error ? error.message.split('\n').slice(0, 8).join(' | ') : String(error);
      checks.push({ name, status: 'fail', detail });
      console.error(`FAIL ${name}: ${detail}`);
      if (fatal) throw error;
    }
  };
  const pageUrl = (() => {
    const url = new URL(options.baseUrl);
    if (!url.searchParams.has('lat') || !url.searchParams.has('lon') || !url.searchParams.has('z')) {
      url.searchParams.set('lat', '40');
      url.searchParams.set('lon', '-100');
      url.searchParams.set('z', '3');
    }
    return url.href;
  })();
  const context = await browser.newContext({ viewport: { width: 1200, height: viewportHeight(1200) }, locale: 'en-GB' });
  const page = await context.newPage();
  page.on('request', request => { if (numericRequest(request.url())) numericRequests.push(request.url()); });
  page.on('pageerror', error => pageErrors.push(error.message));
  try {
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await page.locator('#toggle-wind').waitFor({ state: 'visible', timeout: timeoutMs });
    await page.locator('.sh-wind [role="slider"]').waitFor({ state: 'visible', timeout: timeoutMs });
    await run('the wind column and its switch are visible', async () => {
      const trigger = page.locator('#toggle-wind'), column = page.locator('.sh-wind');
      assert(await trigger.isVisible(), 'The wind switch is not visible');
      assert(await trigger.evaluate(el => !!el.closest('.sh-wind')), '#toggle-wind is not in the wind column');
      const label = await trigger.getAttribute('aria-label');
      assert(label?.startsWith('Wind') === true, `Unexpected wind channel label: ${label}`);
      assert((await column.getByRole('slider', { name: 'Wind height' }).getAttribute('aria-valuetext'))?.length, 'The wind height has no value text');
      assert(await column.getByRole('button', { name: 'TOL · Wind at top of lift', exact: true }).isVisible(), 'The top of lift stop is not visible');
      assert(await column.getByRole('button', { name: 'SFC · Wind at the surface', exact: true }).isVisible(), 'The surface stop is not visible');
    });

    await run('fixture wind field loads through the API', async () => {
      await page.waitForFunction(() => document.querySelector('.ck-track') !== null, undefined, { timeout: timeoutMs });
      await waitForNumericSchema(page, numericRequests, timeoutMs);
      await windReady(page, timeoutMs);
      await waitForMatchingRaster(page, timeoutMs);
    });

    await run('barbs layer mounts on a sized map', async () => {
      assert(await chooseStyle(page, 'Barbs') === 'Barbs', 'Barbs style did not select');
      await windReady(page, timeoutMs);
      await waitForMatchingRaster(page, timeoutMs);
      await settleFrames(page);
      const canvas = await readWindCanvas(page);
      assert(canvas.canvasCount > 0, 'No map canvas was found');
      assert(canvas.container.width > 100 && canvas.container.height > 100, `Map container is ${canvas.container.width}x${canvas.container.height}`);
      assert(canvas.visibleBackingReady, `Map canvas backing is ${canvas.backing.width}x${canvas.backing.height}`);
    });

    await run('style switching reuses the resident field', async () => {
      const before = numericRequests.length;
      const group = await openWindStyle(page);
      const pause = group.locator('.more-pause');
      await group.getByRole('button', { name: 'Barbs', exact: true }).click();
      assert(await windStyle(page) === 'Barbs', 'Barbs style did not select');
      assert(await group.getByRole('button', { name: 'Barbs', exact: true }).getAttribute('aria-pressed') === 'true', 'Barbs pill is not pressed');
      assert(await pause.isDisabled(), 'Pause is enabled for barbs');
      await group.getByRole('button', { name: 'Both', exact: true }).click();
      assert(await windStyle(page) === 'Both', 'Hybrid style did not select');
      await group.getByRole('button', { name: 'Trails', exact: true }).click();
      assert(await windStyle(page) === 'Trails', 'Trails style did not select');
      assert(await pause.getAttribute('aria-label') === 'Pause wind', `Unexpected pause label: ${await pause.getAttribute('aria-label')}`);
      await pause.click();
      assert(await pause.getAttribute('aria-pressed') === 'true', 'Pause wind did not pause trails');
      assert(await pause.getAttribute('aria-label') === 'Play wind', 'Paused wind does not offer Play wind');
      await pause.click();
      assert(await pause.getAttribute('aria-pressed') === 'false', 'Play wind did not resume trails');
      await group.getByRole('button', { name: 'Barbs', exact: true }).click();
      assert(await windStyle(page) === 'Barbs', 'Barbs style did not reselect');
      await closeSheet(page);
      await settleFrames(page);
      assert(numericRequests.length === before, `Style changes made ${numericRequests.length - before} numeric requests`);
    });

    await run('surface, AGL and lift heights reuse the resident field', async () => {
      const column = page.locator('.sh-wind'), range = column.getByRole('slider', { name: 'Wind height' });
      const before = numericRequests.length;
      await column.getByRole('button', { name: 'SFC · Wind at the surface', exact: true }).click();
      assert(await range.getAttribute('aria-valuenow') === '0', 'The surface did not select');
      await range.focus();
      for (let step = 0; step < 8; step++) await page.keyboard.press('ArrowUp');
      assert(await range.getAttribute('aria-valuenow') === '8', 'Eight steps up did not reach the eighth rung');
      assert((await range.getAttribute('aria-valuetext'))?.includes('AGL') === true, 'AGL value text is missing');
      assert(await column.locator('.sh-wind-pill').isVisible(), 'The pill does not show a height between the ends');
      await column.getByRole('button', { name: 'TOL · Wind at top of lift', exact: true }).click();
      assert(await range.getAttribute('aria-valuenow') === await range.getAttribute('aria-valuemax'), 'Top of lift did not select the top of the ladder');
      await column.getByRole('button', { name: 'SFC · Wind at the surface', exact: true }).click();
      assert(await range.getAttribute('aria-valuetext') === 'Surface', 'The height does not read Surface');
      assert(await column.getAttribute('data-off') === null, 'Wind visibility changed with height selection');
      await settleFrames(page);
      assert(numericRequests.length === before, `Height changes made ${numericRequests.length - before} numeric requests`);
    });

    await run('the Layers sheet opens without moving the wind switch or scrolling', async () => {
      const trigger = page.locator('#toggle-wind');
      const beforeTrigger = await trigger.boundingBox();
      const beforeScroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      const group = await openWindStyle(page);
      const afterTrigger = await trigger.boundingBox();
      const afterScroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      assert(JSON.stringify(beforeTrigger) === JSON.stringify(afterTrigger), 'Opening the Layers sheet moved the wind switch');
      assert(afterScroll.x === beforeScroll.x && afterScroll.y === beforeScroll.y, 'Opening the Layers sheet scrolled the page');
      const sheetRect = rectOf(await page.locator('#layers-sheet').boundingBox(), 'Layers sheet');
      const groupRect = rectOf(await group.boundingBox(), 'Wind style row');
      assert(groupRect.top >= sheetRect.top - 0.5 && groupRect.bottom <= sheetRect.bottom + 0.5, 'Wind style row is outside the Layers sheet');
      const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
      assert(sheetRect.left >= 0 && sheetRect.right <= viewport.width, 'The Layers sheet crosses the viewport edge');
      assert(sheetRect.bottom <= viewport.height, 'The Layers sheet crosses the bottom viewport edge');
      await closeSheet(page);
    });

    await run('point card, Windgram and close preserve marker lifecycle', async () => {
      const map = await page.locator('#map').boundingBox();
      assert(map !== null, 'Map element is missing');
      const summary = page.locator('#point-summary');
      const marker = page.locator('.point-marker');
      await page.mouse.click(map.x + map.width / 2, map.y + map.height / 2);
      await summary.waitFor({ state: 'visible', timeout: timeoutMs });
      assert(await marker.isVisible(), 'Selected point marker dot is not visible');
      assert(!(await windgramExpanded(page)), 'Windgram opened before its action was chosen');
      // The fixture's point series carries no 10 m wind, so the rose may read unavailable; it must still render.
      await page.waitForFunction(() => !!document.querySelector('#point-summary :is(.point-rose-btn, .point-rose)')?.getAttribute('aria-label'), undefined, { timeout: timeoutMs });
      // The wind rose can cover the canvas to the right of the marker.
      const first = await page.evaluate(() => history.state.avView.at as { lat: number; lon: number });
      const canvas = page.locator('#map canvas.maplibregl-canvas');
      await canvas.click({ position: { x: map.width / 2 - 80, y: map.height / 2 + 40 }, timeout: timeoutMs });
      await page.waitForFunction(before => {
        const at = history.state?.avView?.at;
        return at && Number.isFinite(at.lat) && Number.isFinite(at.lon) && (at.lat !== before.lat || at.lon !== before.lon);
      }, first, { timeout: timeoutMs });
      await summary.waitFor({ state: 'visible', timeout: timeoutMs });
      assert(await marker.count() === 1 && await marker.isVisible(), 'Moving the point did not keep exactly one marker');

      const opening = await page.evaluate(() => performance.now());
      await summary.locator('.point-actions button').first().click();
      await page.waitForFunction(() => { const card = document.querySelector('#point-card') as HTMLElement | null; return !!card && !card.hidden && !card.hasAttribute('data-collapsed'); }, undefined, { timeout: timeoutMs });
      assert(await page.locator('#point-card').isVisible(), 'Windgram is not visible after its action');
      await page.locator('#point-card .av-windgram-host .sky-days').first().waitFor({ state: 'visible', timeout: timeoutMs });
      const btn3d = page.locator('.day-views .day-view').nth(1);
      if (await btn3d.isVisible()) {
        const active = await page.waitForFunction(() => document.querySelectorAll('.day-views .day-view')[1]?.getAttribute('aria-pressed') === 'true', undefined, { timeout: 5_000 }).then(() => true, () => false);
        assert(active, `3 days view should be active by default (aria-pressed=${await btn3d.getAttribute('aria-pressed')})`);
      }
      await page.keyboard.press('Escape');
      await summary.waitFor({ state: 'visible', timeout: timeoutMs });
      assert(await page.locator('#point-card').getAttribute('data-collapsed') !== null, 'Escape did not collapse the Windgram to the card');
      assert(await marker.isVisible(), 'Collapsing the Windgram removed the marker');
      await page.keyboard.press('Escape');
      await summary.waitFor({ state: 'hidden', timeout: timeoutMs });
      assert(!(await marker.isVisible()), 'Point marker dot remained visible after Escape closed the card');

      // Opening the bottom-docked Windgram above pans the selected point into the upper band;
      // click there so reopening stays inside the fixture domain without panning south again.
      await page.waitForFunction(start => {
        const settled = performance.getEntriesByName('av:settled').at(-1)?.startTime;
        return settled !== undefined && settled >= start && performance.now() - settled >= 150;
      }, opening, { timeout: timeoutMs });
      await canvas.click({ position: { x: map.width / 2, y: map.height * 0.25 }, timeout: timeoutMs });
      await summary.waitFor({ state: 'visible', timeout: timeoutMs });
      await summary.press('Enter');
      await page.waitForFunction(() => !document.querySelector('#point-card')?.hasAttribute('data-collapsed'), undefined, { timeout: timeoutMs });
      await page.locator('#point-card-close').click();
      await page.waitForFunction(() => document.querySelector('#point-card')?.hasAttribute('data-collapsed') === true, undefined, { timeout: timeoutMs });
      if (await summary.isVisible()) await page.locator('#point-close').click();
      await summary.waitFor({ state: 'hidden', timeout: timeoutMs });
      assert(!(await marker.isVisible()), 'Point marker dot remained visible after the close buttons');
    }, false);

    await run('unit switch updates the wind height label', async () => {
      const column = page.locator('.sh-wind'), range = column.getByRole('slider', { name: 'Wind height' }), unit = column.locator('.sh-wind-pill > span');
      const before = numericRequests.length;
      await range.focus();
      await page.keyboard.press('ArrowUp');
      await setUnits(page, 'metric');
      assert((await unit.textContent())?.trim() === 'm AGL', 'The metric height does not read m AGL');
      const metricValue = await range.getAttribute('aria-valuenow');
      await setUnits(page, 'imperial');
      assert((await unit.textContent())?.trim() === 'ft AGL', 'The imperial height does not read ft AGL');
      assert(await range.getAttribute('aria-valuenow') === metricValue, 'Unit switch changed the physical height');
      await settleFrames(page);
      assert(numericRequests.length === before, `Unit changes made ${numericRequests.length - before} numeric requests`);
    });

    await run('unit switch updates point wind labels', async () => {
      await setUnits(page, 'metric');
      const map = await page.locator('#map').boundingBox();
      assert(map !== null, 'Map element is missing');
      await page.mouse.click(map.x + map.width - 325, map.y + map.height * 0.25);
      await page.locator('#point-summary').waitFor({ state: 'visible', timeout: timeoutMs });
      await pointWind(page, 'km/h', timeoutMs);
      await setUnits(page, 'imperial');
      const imperial = await pointWind(page, 'mph', timeoutMs);
      assert(!imperial.includes('km/h'), `Point wind is not imperial: ${imperial}`);
    }, false);
    await closeSheet(page);
    await closePointIfOpen(page);
    await setUnits(page, 'metric');

    await run('time change redraws wind for the selected hour', async () => {
      await chooseStyle(page, 'Barbs');
      await windReady(page, timeoutMs);
      await settleFrames(page);
      const mapEl = page.locator('#map');
      const mapBox = await mapEl.boundingBox();
      assert(mapBox !== null && mapBox.width > 200 && mapBox.height > 200, 'Map box is too small');
      const clip = {
        x: Math.round(mapBox.x + mapBox.width * 0.2),
        y: Math.round(mapBox.y + mapBox.height * 0.2),
        width: Math.round(mapBox.width * 0.5),
        height: Math.round(mapBox.height * 0.5)
      };
      const beforePixels = await page.screenshot({ clip });
      const tape = page.locator('#clock [role="slider"]');
      const selected = await tape.getAttribute('aria-valuenow');
      const max = Number(await tape.getAttribute('aria-valuemax'));
      // Step one frame, then check the map redrew.
      await tape.focus();
      await page.keyboard.press(Number(selected) >= max ? 'ArrowLeft' : 'ArrowRight');
      await page.waitForFunction(before => document.querySelector('#clock [role="slider"]')?.getAttribute('aria-valuenow') !== before, selected, { timeout: timeoutMs });
      await windReady(page, timeoutMs);
      await settleFrames(page);
      const afterPixels = await page.screenshot({ clip });
      assert(Buffer.compare(beforePixels, afterPixels) !== 0, 'Rendered WebGL map pixels did not update on time change');
    });

    await run('320, 390 and 1200 px keep the wind column, right column, Field dock and Clock clear, in m AGL and ft MSL', async () => {
      // Feet and MSL make the longest rung labels (`3.3k`, `9.8k`).
      for (const pass of ['m AGL', 'ft MSL'] as const) {
        if (pass === 'ft MSL') { await setUnits(page, 'imperial'); await setReference(page, 'msl'); }
        for (const width of [320, 390, 1200]) {
          await page.setViewportSize({ width, height: viewportHeight(width) });
          await settleFrames(page);
          const layout = await page.evaluate(() => {
            // A named function in this callback is rewritten to call __name, which the page does not define.
            const targets = [
              ['column', '.sh-wind-col'],
              ['trigger', '#toggle-wind'],
              ['rail', '#right-rail'],
              ['dock', '#field-dock'],
              ['clock', '#clock'],
              ['tape', '#clock [role="slider"]']
            ] as const;
            const boxes = { column: null, trigger: null, rail: null, dock: null, clock: null, tape: null } as Record<(typeof targets)[number][0], Rect | null>;
            for (const [name, selector] of targets) {
              const el = document.querySelector(selector);
              if (!el) continue;
              const style = getComputedStyle(el);
              if (style.display === 'none' || style.visibility === 'hidden') continue;
              const r = el.getBoundingClientRect();
              if (r.width <= 0) continue;
              boxes[name] = { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
            }
            const windBackings: Array<{ width: number; height: number }> = [];
            let mapBacking: { width: number; height: number } | null = null;
            for (const canvas of Array.from(document.querySelectorAll<HTMLCanvasElement>('#map canvas'))) {
              if (canvas.classList.contains('maplibregl-canvas')) {
                mapBacking = { width: canvas.width, height: canvas.height };
                continue;
              }
              if (canvas.getContext('2d')) windBackings.push({ width: canvas.width, height: canvas.height });
            }
            return {
              innerWidth: window.innerWidth,
              innerHeight: window.innerHeight,
              appTop: document.querySelector('#app')?.getBoundingClientRect().top,
              documentWidth: document.documentElement.scrollWidth,
              bodyWidth: document.body.scrollWidth,
              // A rung's label must fit inside the ladder, whatever the units.
              clippedRungs: Array.from(document.querySelectorAll<HTMLElement>('.sh-wind-rung > span')).filter(label => {
                const track = label.closest('.sh-wind-track')!.getBoundingClientRect(), box = label.getBoundingClientRect();
                return track.height > 0 && box.left < track.left - 0.5;
              }).map(label => label.textContent ?? ''),
              ...boxes,
              hasStatusDom: Boolean(document.querySelector('#frame-status')),
              windBackings,
              mapBacking
            };
          });
          assert(layout.documentWidth <= layout.innerWidth + 1, `${width}px ${pass} page has horizontal overflow`);
          assert(layout.bodyWidth <= layout.innerWidth + 1, `${width}px ${pass} body has horizontal overflow`);
          assert(layout.appTop === 0, `${width}px ${pass} app starts at ${layout.appTop}px`);
          assert(layout.column !== null && layout.trigger !== null, `${width}px ${pass} wind column or #toggle-wind is missing`);
          assert(layout.dock !== null && layout.clock !== null && layout.tape !== null && layout.rail !== null, `${width}px ${pass} Field dock, Clock or right column is missing`);
          assert(layout.tape.height >= 34, `${width}px ${pass} Clock tape is ${layout.tape.height}px tall`);
          const sized = layout.windBackings.filter(backing => backing.width > 100 && backing.height > 100);
          const parked = layout.windBackings.filter(backing => backing.width === 1 && backing.height === 1);
          const mapDrawsWind = sized.length === 0 && (layout.mapBacking?.width ?? 0) > 100 && (layout.mapBacking?.height ?? 0) > 100;
          assert((sized.length > 0 || mapDrawsWind) && sized.length + parked.length === layout.windBackings.length, `${width}px ${pass} wind canvas backing is ${layout.windBackings.map(backing => `${backing.width}x${backing.height}`).join(', ')}`);
          for (const [name, rect] of [['wind column', layout.column], ['Field dock', layout.dock], ['Clock', layout.clock], ['right column', layout.rail]] as const) {
            assert(rect.left >= -0.5 && rect.right <= layout.innerWidth + 0.5, `${width}px ${pass} ${name} crosses the viewport edge`);
            assert(rect.top >= -0.5 && rect.bottom <= layout.innerHeight + 0.5, `${width}px ${pass} ${name} crosses the vertical viewport edge`);
          }
          assert(!intersects(layout.column, layout.clock), `${width}px ${pass} wind column overlaps the Clock`);
          assert(!intersects(layout.column, layout.rail), `${width}px ${pass} wind column overlaps the right column`);
          assert(!intersects(layout.column, layout.dock), `${width}px ${pass} wind column overlaps the Field dock`);
          assert(!intersects(layout.rail, layout.clock), `${width}px ${pass} right column overlaps the Clock`);
          assert(!intersects(layout.dock, layout.clock), `${width}px ${pass} Field dock overlaps the Clock`);
          // The map keeps its room: the Field dock and Clock together take no more than this.
          const stackCap = width >= 761 ? 160 : 200, stack = layout.innerHeight - layout.dock.top;
          assert(stack <= stackCap, `${width}px ${pass} bottom stack is ${stack}px tall, cap ${stackCap}`);
          assert(layout.clippedRungs.length === 0, `${width}px ${pass} wind ladder labels are clipped: ${layout.clippedRungs.join(', ')}`);
          assert(layout.hasStatusDom, `${width}px ${pass} forecast status region is missing`);
          const clockFloor = width >= 761 ? 560 : width - 40;
          assert(layout.clock.width >= clockFloor, `${width}px ${pass} Clock width is ${layout.clock.width}`);
        }
      }

      // Open the Field's key at 1200 px and verify the opacity slider inside it is accessible and bounded.
      await page.setViewportSize({ width: 1200, height: viewportHeight(1200) });
      await settleFrames(page);
      await openSheet(page, '#layers-open', '#layers-sheet');
      await page.locator('#layers-sheet .layers-tile[aria-pressed="true"]').click();
      await page.locator('#key-sheet').waitFor({ state: 'visible' });
      const opacityBox = await page.locator('#opacity').boundingBox();
      assert(opacityBox !== null && opacityBox.width >= 24, 'The opacity slider is missing from the key');
      await closeSheet(page);
    });

    // Release the desktop map's running WebGL layers before opening the phone contexts.
    await page.close();
    checks.push(...await runCompactViewportSmoke(browser, pageUrl, timeoutMs, pageErrors));

    if (pageErrors.length) {
      checks.push({ name: 'page has no runtime errors', status: 'fail', detail: pageErrors[0] });
      console.error(`FAIL page has no runtime errors: ${pageErrors[0]}`);
    } else {
      checks.push({ name: 'page has no runtime errors', status: 'pass' });
      console.log('PASS page has no runtime errors');
    }
  } catch (error) {
    if (checks.length === 0 || checks.at(-1)?.status !== 'fail') {
      const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
      checks.push({ name: 'wind feature smoke completed', status: 'fail', detail });
      console.error(`FAIL wind feature smoke completed: ${detail}`);
    }
  } finally {
    await context.close();
    if (!sharedBrowser) await browser.close();
  }
  return results();
}

async function runWithOfflineFixture(options: Omit<WindFeatureSmokeOptions, 'baseUrl'>): Promise<WindFeatureSmokeResult> {
  const data = await prepareFixtureData();
  try {
    const stack = await startFixtureStack(data);
    try { return await runWindFeatureSmoke({ ...options, baseUrl: stack.baseUrl }); }
    finally { await stack.close(); }
  } finally {
    await data.dispose();
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    strict: true,
    allowPositionals: false,
    options: {
      url: { type: 'string' },
      fixture: { type: 'boolean' },
      channel: { type: 'string' },
      headed: { type: 'boolean' },
      timeout: { type: 'string' },
      help: { type: 'boolean' }
    }
  });
  if (values.help) {
    console.log('Usage: node --import tsx scripts/wind-feature-smoke.ts [--fixture | --url http://127.0.0.1:5173] [--channel chrome] [--headed] [--timeout 45000]');
    return;
  }
  if (values.fixture && values.url) throw new Error('--fixture and --url are mutually exclusive');
  const timeout = values.timeout === undefined ? 45_000 : Number(values.timeout);
  if (!Number.isInteger(timeout) || timeout < 5_000) throw new Error('--timeout must be an integer of at least 5000 ms');
  const result = values.fixture
    ? await runWithOfflineFixture({ channel: values.channel, headed: values.headed, timeoutMs: timeout })
    : await runWindFeatureSmoke({
      baseUrl: /^[a-z]+:\/\//i.test(values.url ?? 'http://127.0.0.1:5173') ? (values.url ?? 'http://127.0.0.1:5173') : `http://${values.url}`,
      channel: values.channel,
      headed: values.headed,
      timeoutMs: timeout
    });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(`wind-feature-smoke: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
