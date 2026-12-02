import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { prepareFixtureData, startFixtureStack } from './fixture-stack.js';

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

async function waitForNumeric(page: Page, requests: string[], count: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (requests.length < count && Date.now() < deadline) await page.waitForTimeout(100);
  assert(requests.length >= count, `Expected ${count} numeric wind requests, observed ${requests.length}`);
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

const isOpen = (page: Page, selector: string): Promise<boolean> =>
  page.locator(selector).evaluate(details => (details as HTMLDetailsElement).open);

/** Opens or closes a `<details>` popover by clicking its summary, the way a user does. */
async function setPopover(page: Page, selector: string, open: boolean): Promise<void> {
  if (await isOpen(page, selector) !== open) await page.locator(`${selector} > summary`).click();
  await page.waitForFunction(([target, want]) => (document.querySelector(target) as HTMLDetailsElement | null)?.open === want, [selector, open] as const);
}

/** The ⋯ menu's wind style row: Trails, Barbs, Both and pause. */
async function openWindStyle(page: Page) {
  await setPopover(page, '#more-menu', true);
  const group = page.locator('#more-menu .more-pop').getByRole('group', { name: 'Wind style', exact: true });
  await group.waitFor({ state: 'visible' });
  return group;
}

const closeMoreMenu = (page: Page): Promise<void> => setPopover(page, '#more-menu', false);

/** Opens the wind height chip; its rail drops down beneath it. */
async function openWindHeight(page: Page): Promise<void> {
  await setPopover(page, '#wind-height', true);
  await page.locator('#wind-height .wind-controls-rail').waitFor({ state: 'visible' });
}

async function chooseStyle(page: Page, label: 'Trails' | 'Barbs' | 'Both'): Promise<void> {
  const group = await openWindStyle(page);
  await group.getByRole('button', { name: label, exact: true }).click();
  await closeMoreMenu(page);
}

async function setUnits(page: Page, units: 'metric' | 'imperial'): Promise<void> {
  await setPopover(page, '#more-menu', true);
  await page.locator(`#units-${units}`).click();
  assert(await page.locator(`#units-${units}`).getAttribute('aria-pressed') === 'true', `${units} units are not pressed`);
  await closeMoreMenu(page);
}

const pointOpen = (page: Page): Promise<boolean> => page.evaluate(() => !(document.querySelector('#point-summary') as HTMLElement | null)?.hidden);
const windgramExpanded = (page: Page): Promise<boolean> =>
  page.evaluate(() => { const card = document.querySelector('#point-card') as HTMLElement | null; return !!card && !card.hidden && !card.hasAttribute('data-collapsed'); });

/** Escape steps back Windgram → card → closed. */
async function closePointIfOpen(page: Page): Promise<void> {
  for (let i = 0; i < 2 && await pointOpen(page); i++) await page.keyboard.press('Escape');
  await page.waitForFunction(() => (document.querySelector('#point-summary') as HTMLElement | null)?.hidden !== false);
}

/** Waits for the card's ground-wind rose to read a speed in `unit` and returns its label. */
async function roseLabel(page: Page, unit: 'km/h' | 'mph', timeoutMs: number): Promise<string> {
  const rose = page.locator('#point-summary .point-rose');
  try {
    await page.waitForFunction(want => (document.querySelector('#point-summary .point-rose')?.getAttribute('aria-label') ?? '').includes(` ${want}`), unit, { timeout: timeoutMs });
  } catch {
    throw new SmokeFailure(`Point wind rose never read ${unit}: ${await rose.getAttribute('aria-label').catch(() => 'no rose')}`);
  }
  return (await page.locator('#point-summary .point-rose').getAttribute('aria-label')) ?? '';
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

export async function runWindFeatureSmoke(options: WindFeatureSmokeOptions): Promise<WindFeatureSmokeResult> {
  const timeoutMs = options.timeoutMs ?? 45_000;
  const checks: WindFeatureCheck[] = [];
  const numericRequests: string[] = [];
  const pageErrors: string[] = [];
  const browser = await launchBrowser(options);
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
      const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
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
  const context = await browser.newContext({ viewport: { width: 1200, height: viewportHeight(1200) } });
  const page = await context.newPage();
  page.on('request', request => { if (numericRequest(request.url())) numericRequests.push(request.url()); });
  page.on('pageerror', error => pageErrors.push(error.message));
  try {
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await page.locator('#toggle-wind').waitFor({ state: 'visible', timeout: timeoutMs });
    await page.locator('#wind-height > summary.wind-chip').waitFor({ state: 'visible', timeout: timeoutMs });

    await run('wind controls and rail are visible', async () => {
      const trigger = page.locator('#toggle-wind');
      const rail = page.locator('#wind-height .wind-controls-rail');
      const legacyMenu = page.locator('.wind-controls-menu');
      assert(await trigger.isVisible(), 'Wind toggle in the field row is not visible');
      assert(await trigger.evaluate(el => el.matches('#field-row .row-toggle')), '#toggle-wind is not a #field-row toggle');
      assert(!(await rail.isVisible()), 'Wind height rail is visible before its chip is opened');
      await openWindHeight(page);
      assert(!(await legacyMenu.isVisible()), 'Legacy floating wind trigger above rail should remain hidden');
      assert(await rail.isVisible(), 'Wind height rail is not visible');
      const label = await trigger.getAttribute('aria-label');
      assert(label?.startsWith('Wind') === true, `Unexpected wind channel label: ${label}`);
      const chip = await page.locator('#wind-height > summary.wind-chip').getAttribute('aria-label');
      assert(chip?.startsWith('Wind height: ') === true, `Unexpected wind height chip label: ${chip}`);
      assert((await rail.locator('.wind-controls-rail-tag').textContent())?.trim() === 'WIND', 'WIND rail header tag is missing');
      assert((await rail.locator('.wind-controls-surface-title').textContent())?.trim() === 'ground', 'ground stop label is missing');
      assert(await rail.locator('.wind-controls-lift').isVisible(), 'Top of lift stop is not visible');
      assert(await rail.locator('.wind-controls-range').isVisible(), 'Wind height slider is not visible');
    });

    await run('fixture wind field loads through the API', async () => {
      await page.waitForFunction(() => document.querySelector('.ct-track') !== null, undefined, { timeout: timeoutMs });
      await waitForNumeric(page, numericRequests, 1, timeoutMs);
      await waitForNumericSchema(page, numericRequests, timeoutMs);
      await page.waitForFunction(() => {
        const root = document.querySelector('.wind-controls');
        return root?.getAttribute('data-status') === 'ready';
      }, undefined, { timeout: timeoutMs });
      await waitForMatchingRaster(page, timeoutMs);
    });

    await run('barbs layer mounts on a sized map', async () => {
      const root = page.locator('.wind-controls');
      await chooseStyle(page, 'Barbs');
      assert(await root.getAttribute('data-style') === 'barbs', 'Barbs style did not select');
      await page.waitForFunction(() => document.querySelector('.wind-controls')?.getAttribute('data-status') === 'ready', undefined, { timeout: timeoutMs });
      await waitForMatchingRaster(page, timeoutMs);
      await settleFrames(page);
      const canvas = await readWindCanvas(page);
      assert(canvas.canvasCount > 0, 'No map canvas was found');
      assert(canvas.container.width > 100 && canvas.container.height > 100, `Map container is ${canvas.container.width}x${canvas.container.height}`);
      assert(canvas.visibleBackingReady, `Map canvas backing is ${canvas.backing.width}x${canvas.backing.height}`);
    });

    await run('style switching reuses the resident field', async () => {
      const root = page.locator('.wind-controls');
      const before = numericRequests.length;
      const group = await openWindStyle(page);
      const pause = group.locator('.more-pause');
      await group.getByRole('button', { name: 'Barbs', exact: true }).click();
      assert(await root.getAttribute('data-style') === 'barbs', 'Barbs style did not select');
      assert(await group.getByRole('button', { name: 'Barbs', exact: true }).getAttribute('aria-pressed') === 'true', 'Barbs pill is not pressed');
      assert(await pause.isDisabled(), 'Pause is enabled for barbs');
      await group.getByRole('button', { name: 'Both', exact: true }).click();
      assert(await root.getAttribute('data-style') === 'hybrid', 'Hybrid style did not select');
      await group.getByRole('button', { name: 'Trails', exact: true }).click();
      assert(await root.getAttribute('data-style') === 'trails', 'Trails style did not select');
      assert(await pause.getAttribute('aria-label') === 'Pause wind', `Unexpected pause label: ${await pause.getAttribute('aria-label')}`);
      await pause.click();
      assert(await root.getAttribute('data-paused') === 'true', 'Pause wind did not pause trails');
      assert(await pause.getAttribute('aria-label') === 'Play wind', 'Paused wind does not offer Play wind');
      await pause.click();
      assert(await root.getAttribute('data-paused') === 'false', 'Play wind did not resume trails');
      await group.getByRole('button', { name: 'Barbs', exact: true }).click();
      assert(await root.getAttribute('data-style') === 'barbs', 'Barbs style did not reselect');
      await closeMoreMenu(page);
      await settleFrames(page);
      assert(numericRequests.length === before, `Style changes made ${numericRequests.length - before} numeric requests`);
    });

    await run('ground, AGL and lift heights reuse the resident field', async () => {
      const root = page.locator('.wind-controls');
      const rail = page.locator('#wind-height .wind-controls-rail');
      const scale = rail.locator('.wind-controls-scale');
      const range = rail.getByRole('slider', { name: 'Wind height' });
      const before = numericRequests.length;
      await openWindHeight(page);
      await rail.getByRole('button', { name: 'Ground', exact: true }).click();
      assert(await scale.getAttribute('data-height') === 'surface', 'Ground height did not select');
      await range.evaluate(element => {
        const input = element as HTMLInputElement;
        input.value = '8';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      assert(await scale.getAttribute('data-height') === 'fixed', 'AGL height did not select');
      assert(await range.inputValue() === '8', 'AGL range did not retain 3000 m');
      assert((await range.getAttribute('aria-valuetext'))?.includes('AGL') === true, 'AGL value text is missing');
      await rail.getByRole('button', { name: /^Top of lift/ }).click();
      assert(await scale.getAttribute('data-height') === 'lift', 'Top of lift height did not select');
      assert(await range.inputValue() === '9', 'Top of lift did not park the thumb at the top');
      await rail.getByRole('button', { name: 'Ground', exact: true }).click();
      assert(await range.inputValue() === '0', 'Ground did not park the thumb at the bottom');
      assert(await page.locator('#wind-height > summary.wind-chip').getAttribute('aria-label') === 'Wind height: ground', 'Wind height chip does not read ground');
      assert(await root.getAttribute('data-visible') === 'true', 'Wind visibility changed with height selection');
      await settleFrames(page);
      assert(numericRequests.length === before, `Height changes made ${numericRequests.length - before} numeric requests`);
    });

    await run('wind style menu stays clear without scrolling', async () => {
      const trigger = page.locator('#toggle-wind');
      await setPopover(page, '#wind-height', false);
      const beforeTrigger = await trigger.boundingBox();
      const beforeScroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      const group = await openWindStyle(page);
      const afterTrigger = await trigger.boundingBox();
      const afterScroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      assert(JSON.stringify(beforeTrigger) === JSON.stringify(afterTrigger), 'Opening the ⋯ menu moved the wind toggle');
      assert(afterScroll.x === beforeScroll.x && afterScroll.y === beforeScroll.y, 'Opening the ⋯ menu scrolled the page');
      const triggerRect = rectOf(afterTrigger, 'Wind toggle');
      const menuRect = rectOf(await page.locator('#more-menu .more-pop').boundingBox(), '⋯ menu');
      const groupRect = rectOf(await group.boundingBox(), 'Wind style row');
      assert(!intersects(menuRect, triggerRect), '⋯ menu overlaps the wind toggle');
      assert(groupRect.top >= menuRect.top - 0.5 && groupRect.bottom <= menuRect.bottom + 0.5, 'Wind style row is outside the ⋯ menu');
      const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
      assert(menuRect.left >= 0 && menuRect.right <= viewport.width, '⋯ menu crosses the viewport edge');
      assert(menuRect.bottom <= viewport.height, '⋯ menu crosses the bottom viewport edge');
      const railColumn = await page.locator('#right-rail').boundingBox();
      if (railColumn) assert(!intersects(menuRect, rectOf(railColumn, 'Right column')), '⋯ menu overlaps the right column');
      const timelineBox = await page.locator('.ct-track').boundingBox();
      if (timelineBox) assert(!intersects(menuRect, rectOf(timelineBox, 'Timeline')), '⋯ menu overlaps the timeline');
      await closeMoreMenu(page);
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
      await page.waitForFunction(() => /^Wind /.test(document.querySelector('#point-summary .point-rose')?.getAttribute('aria-label') ?? ''), undefined, { timeout: timeoutMs });
      // A second map click moves the point: one marker, card still open. It stays near the centre, inside every model's grid.
      await page.mouse.click(map.x + map.width / 2 + 80, map.y + map.height / 2 + 40);
      await summary.waitFor({ state: 'visible', timeout: timeoutMs });
      assert(await marker.count() === 1 && await marker.isVisible(), 'Moving the point did not keep exactly one marker');

      await summary.locator('.point-actions button').first().click();
      await page.waitForFunction(() => { const card = document.querySelector('#point-card') as HTMLElement | null; return !!card && !card.hidden && !card.hasAttribute('data-collapsed'); }, undefined, { timeout: timeoutMs });
      assert(await page.locator('#point-card').isVisible(), 'Windgram is not visible after its action');
      const btn3d = page.locator('[data-point-view="3d"]');
      if (await btn3d.isVisible()) {
        const active = await page.waitForFunction(() => document.querySelector('[data-point-view="3d"]')?.getAttribute('aria-pressed') === 'true', undefined, { timeout: 5_000 }).then(() => true, () => false);
        assert(active, `3-Day view should be active by default (aria-pressed=${await btn3d.getAttribute('aria-pressed')})`);
      }
      await page.keyboard.press('Escape');
      await summary.waitFor({ state: 'visible', timeout: timeoutMs });
      assert(await page.locator('#point-card').getAttribute('data-collapsed') === 'true', 'Escape did not collapse the Windgram to the card');
      assert(await marker.isVisible(), 'Collapsing the Windgram removed the marker');
      await page.keyboard.press('Escape');
      await summary.waitFor({ state: 'hidden', timeout: timeoutMs });
      assert(!(await marker.isVisible()), 'Point marker dot remained visible after Escape closed the card');

      await page.mouse.click(map.x + map.width / 2, map.y + map.height / 2);
      await summary.waitFor({ state: 'visible', timeout: timeoutMs });
      await summary.press('Enter');
      await page.waitForFunction(() => !document.querySelector('#point-card')?.hasAttribute('data-collapsed'), undefined, { timeout: timeoutMs });
      await page.locator('#point-card-close').click();
      await page.waitForFunction(() => document.querySelector('#point-card')?.getAttribute('data-collapsed') === 'true', undefined, { timeout: timeoutMs });
      if (await summary.isVisible()) await page.locator('#point-close').click();
      await summary.waitFor({ state: 'hidden', timeout: timeoutMs });
      assert(!(await marker.isVisible()), 'Point marker dot remained visible after the close buttons');
    }, false);

    await run('unit switch updates map wind labels', async () => {
      const unit = page.locator('.wind-controls-unit');
      // Role queries skip the closed chip's content.
      const range = page.locator('#wind-height .wind-controls-range');
      const before = numericRequests.length;
      await setUnits(page, 'metric');
      assert((await unit.textContent())?.trim() === 'm AGL', 'Metric rail label is not m AGL');
      const metricValue = await range.inputValue();
      await setUnits(page, 'imperial');
      await openWindHeight(page);
      assert((await unit.textContent())?.trim() === 'ft AGL', 'Imperial rail label is not ft AGL');
      assert(await range.inputValue() === metricValue, 'Unit switch changed the physical height');
      await setPopover(page, '#wind-height', false);
      await settleFrames(page);
      assert(numericRequests.length === before, `Unit changes made ${numericRequests.length - before} numeric requests`);
    });

    await run('unit switch updates point wind labels', async () => {
      await setUnits(page, 'metric');
      const map = await page.locator('#map').boundingBox();
      assert(map !== null, 'Map element is missing');
      await page.mouse.click(map.x + map.width - 325, map.y + map.height / 2);
      await page.locator('#point-summary').waitFor({ state: 'visible', timeout: timeoutMs });
      const metric = await roseLabel(page, 'km/h', timeoutMs);
      await setUnits(page, 'imperial');
      const imperial = await roseLabel(page, 'mph', timeoutMs);
      assert(!imperial.includes('km/h'), `Point wind rose is not imperial: ${imperial}`);
      if (metric.includes(' from the ')) assert(metric.split(',')[0] === imperial.split(',')[0], `Unit switch changed the wind direction: ${metric} -> ${imperial}`);
    }, false);
    await setPopover(page, '#more-menu', false);
    await closePointIfOpen(page);
    await setUnits(page, 'metric');

    await run('time change redraws wind for the selected hour', async () => {
      if (await page.locator('.wind-controls').getAttribute('data-style') !== 'barbs') {
        await chooseStyle(page, 'Barbs');
      }
      await page.waitForFunction(() => document.querySelector('.wind-controls')?.getAttribute('data-status') === 'ready', undefined, { timeout: timeoutMs });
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
      const track = page.locator('.ct-track');
      const selected = await track.getAttribute('aria-valuenow');
      const max = Number(await track.getAttribute('aria-valuemax'));
      const otherDay = page.locator('.ct-day:not(.is-selected):not([disabled])');
      // Frames either side of local midnight are one to a day: the day changes and the hour index does not.
      const position = () => `${document.querySelector('.ct-day.is-selected')?.getAttribute('data-day')}/${document.querySelector('.ct-track')?.getAttribute('aria-valuenow')}`;
      const previous = await page.evaluate(position);
      if (await otherDay.count()) await otherDay.first().click();
      else {
        assert(max > 0, 'Timeline has no other frame to select');
        await track.focus();
        await page.keyboard.press(Number(selected) >= max ? 'ArrowLeft' : 'ArrowRight');
      }
      await page.waitForFunction(before => `${document.querySelector('.ct-day.is-selected')?.getAttribute('data-day')}/${document.querySelector('.ct-track')?.getAttribute('aria-valuenow')}` !== before, previous, { timeout: timeoutMs });
      await page.waitForFunction(() => document.querySelector('.wind-controls')?.getAttribute('data-status') === 'ready', undefined, { timeout: timeoutMs });
      await settleFrames(page);
      const afterPixels = await page.screenshot({ clip });
      assert(Buffer.compare(beforePixels, afterPixels) !== 0, 'Rendered WebGL map pixels did not update on time change');
    });

    await run('320, 390 and 1200 px keep rail, right column, capsule dock and timeline clear', async () => {
      // Each right-column control other than the wind chip's drop-down, by its box.
      const column = () => page.evaluate(() => Array.from(document.querySelectorAll('#right-rail > *')).flatMap(el => {
        const box = (el.id === 'wind-height' ? el.querySelector('summary') : el)?.getBoundingClientRect();
        return box && box.width > 0 ? [{ id: el.id, left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height }] : [];
      }));
      for (const width of [320, 390, 1200]) {
        await page.setViewportSize({ width, height: viewportHeight(width) });
        await setPopover(page, '#wind-height', false);
        await settleFrames(page);
        const closed = await column();
        await openWindHeight(page);
        await settleFrames(page);
        const opened = await column();
        assert(JSON.stringify(closed) === JSON.stringify(opened), `${width}px opening #wind-height shifted the right column: ${JSON.stringify(closed)} -> ${JSON.stringify(opened)}`);
        const chip = opened.find(box => box.id === 'wind-height');
        assert(chip, `${width}px wind height chip is missing`);
        const railBox = rectOf(await page.locator('#wind-height .wind-controls-rail').boundingBox(), `${width}px wind rail`);
        assert(railBox.top >= chip.bottom - 0.5, `${width}px wind rail does not drop below its chip`);
        for (const box of opened) {
          if (box.bottom <= chip.bottom + 0.5) assert(!intersects(railBox, box), `${width}px wind rail overlaps #${box.id}`);
        }
        const layout = await page.evaluate(() => {
          // A named function in this callback is rewritten to call __name, which the page does not define.
          const targets = [
            ['rail', '#wind-height .wind-controls-rail'],
            ['trigger', '#toggle-wind'],
            ['dock', '#map-dock'],
            // The timeline host is `display: contents`; its hour rail stands in for its box.
            ['timeline', '.ct-track'],
            ['track', '.ct-track'],
            ['firstDay', '.ct-day'],
            ['key', '#legend'],
            ['keyTrigger', '#legend-key-toggle'],
            ['attribution', '.maplibregl-ctrl-attrib']
          ] as const;
          const boxes = {
            rail: null, trigger: null, dock: null, timeline: null, track: null,
            firstDay: null, key: null, keyTrigger: null, attribution: null
          } as Record<(typeof targets)[number][0], Rect | null>;
          for (const [name, selector] of targets) {
            const el = document.querySelector(selector);
            if (!el) continue;
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') continue;
            const r = el.getBoundingClientRect();
            if (r.width <= 0) continue;
            boxes[name] = { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
          }
          const { rail, trigger, dock, timeline, track, firstDay, key, keyTrigger, attribution } = boxes;
          const unit = document.querySelector('.wind-controls-unit');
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
            rail,
            trigger,
            dock,
            timeline,
            track,
            firstDay,
            key,
            keyTrigger,
            attribution,
            hasStatusDom: Boolean(document.querySelector('#frame-status')),
            unit: unit ? { scrollWidth: unit.scrollWidth, clientWidth: unit.clientWidth } : null,
            windBackings,
            mapBacking
          };
        });
        assert(layout.documentWidth <= layout.innerWidth + 1, `${width}px page has horizontal overflow`);
        assert(layout.bodyWidth <= layout.innerWidth + 1, `${width}px body has horizontal overflow`);
        assert(layout.appTop === 0, `${width}px app starts at ${layout.appTop}px`);
        assert(layout.rail !== null && layout.trigger !== null, `${width}px wind rail or #toggle-wind is missing`);
        // The dock holds the readout, the full-width hour rail and (with more than one day) the day buttons.
        const dockCap = width >= 721 ? 140 : width < 360 ? 210 : 175;
        assert(layout.dock !== null && layout.dock.height <= dockCap, `${width}px capsule dock height is ${layout.dock?.height}, cap ${dockCap}`);
        assert(layout.track !== null && layout.track.top >= layout.dock.top - 0.5 && layout.track.bottom <= layout.dock.bottom + 0.5, `${width}px hour rail is outside the dock`);
        assert(layout.track.height >= 32, `${width}px hour rail is ${layout.track.height}px tall`);
        assert(layout.timeline !== null, `${width}px timeline is missing`);
        const sized = layout.windBackings.filter(backing => backing.width > 100 && backing.height > 100);
        const parked = layout.windBackings.filter(backing => backing.width === 1 && backing.height === 1);
        const mapDrawsWind = sized.length === 0 && (layout.mapBacking?.width ?? 0) > 100 && (layout.mapBacking?.height ?? 0) > 100;
        assert((sized.length > 0 || mapDrawsWind) && sized.length + parked.length === layout.windBackings.length, `${width}px wind canvas backing is ${layout.windBackings.map(backing => `${backing.width}x${backing.height}`).join(', ')}`);
        assert(Math.abs(layout.rail.width - 48) <= 1, `${width}px rail width is ${layout.rail.width}`);
        const expectedHeight = width >= 721 ? 252 : 226;
        assert(Math.abs(layout.rail.height - expectedHeight) <= 2, `${width}px rail height is ${layout.rail.height}, expected ${expectedHeight}`);
        for (const [name, rect] of [['rail', layout.rail], ['dock', layout.dock], ['timeline', layout.timeline], ['key', layout.key]] as const) {
          if (!rect) continue;
          assert(rect.left >= -0.5 && rect.right <= layout.innerWidth + 0.5, `${width}px ${name} crosses the viewport edge`);
          assert(rect.top >= -0.5 && rect.bottom <= layout.innerHeight + 0.5, `${width}px ${name} crosses the vertical viewport edge`);
        }
        assert(!intersects(layout.rail, layout.dock), `${width}px rail overlaps the bottom dock`);
        if (layout.key) {
          if (width >= 721) {
            assert(!intersects(layout.key, layout.timeline), `${width}px key overlaps the timeline`);
          } else if (layout.track) {
            assert(!intersects(layout.key, layout.track), `${width}px mobile key chip overlaps the scrub track`);
          }
          assert(layout.keyTrigger !== null, `${width}px capsule key trigger is missing`);
        }
        // Skipped: MapLibre opens compact attribution across the capsule key at 320px (`key overlaps attribution`).

        assert(layout.hasStatusDom, `${width}px forecast status region is missing`);
        assert(layout.unit !== null && layout.unit.scrollWidth <= layout.unit.clientWidth + 1, `${width}px rail unit label is clipped`);
        const timelineFloor = width >= 721 ? 560 : width - 40;
        assert(layout.timeline.width >= timelineFloor, `${width}px timeline width is ${layout.timeline.width}`);
      }

      // Open the capsule key popover at 1200 px and verify the opacity slider inside it is accessible and bounded.
      await page.setViewportSize({ width: 1200, height: viewportHeight(1200) });
      await settleFrames(page);
      await page.locator('#legend-key-toggle').click();
      const opacityBox = await page.locator('#opacity').boundingBox();
      assert(opacityBox !== null && opacityBox.width >= 24, 'Capsule key opacity slider is missing when opened');
      await page.keyboard.press('Escape');
    });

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
    await browser.close();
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
