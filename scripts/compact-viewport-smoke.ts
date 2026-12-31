import type { Browser, Page } from 'playwright';
import { encodeRoute } from '@av/client/route/model';

/** Viewport dimensions exercised by the compact mobile smoke check. */
const COMPACT_VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 320, height: 640 }
] as const;

/** A 360×640 Android's browser viewport, and Chrome's 1.3 font scale and 200% zoom on a 412×660 phone, as CSS viewports (#1064). */
const LARGE_TEXT_VIEWPORTS = [
  { width: 360, height: 512 },
  { width: 317, height: 508 },
  { width: 310, height: 500 },
  { width: 206, height: 330 }
] as const;
const TOP_CONTROLS = ['#route-button', '.model-selected', '#site-search-open', '.locate', '#settings-open'] as const;

/** A 2-hour task (~40 km at 20 km/h) centered inside the synthetic offline fixture domain. */
const COMPACT_ROUTE_POINTS = [
  { lat: 40, lon: -100 },
  { lat: 40, lon: -99.53 }
] as const;

interface ViewportRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

interface CompactViewportSnapshot {
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly documentScrollWidth: number;
  readonly bodyScrollWidth: number;
  readonly rightRail: ViewportRect | null;
  readonly rightRailControls: ReadonlyArray<{ readonly id: string; readonly rect: ViewportRect }>;
  readonly timeline: ViewportRect | null;
  readonly dock: ViewportRect | null;
  readonly pointSummary: ViewportRect | null;
  readonly siteSearchPanel: ViewportRect | null;
  readonly routeStrip: ViewportRect | null;
  readonly routeSummary: ViewportRect | null;
  readonly routeTools: ViewportRect | null;
  readonly routeProfile: ViewportRect | null;
}

interface CompactViewportCheck {
  readonly name: string;
  readonly status: 'pass' | 'fail';
  readonly detail?: string;
}

class CompactSmokeFailure extends Error {}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CompactSmokeFailure(message);
}

function rectsIntersect(a: ViewportRect, b: ViewportRect): boolean {
  return a.right > b.left + 0.5 && a.left < b.right - 0.5 && a.bottom > b.top + 0.5 && a.top < b.bottom - 0.5;
}

function assertNoHorizontalOverflow(snapshot: Pick<CompactViewportSnapshot, 'innerWidth' | 'documentScrollWidth' | 'bodyScrollWidth'>, label: string): void {
  assert(
    snapshot.documentScrollWidth <= snapshot.innerWidth,
    `${label}: horizontal overflow (documentElement.scrollWidth=${snapshot.documentScrollWidth} > innerWidth=${snapshot.innerWidth})`
  );
  assert(
    snapshot.bodyScrollWidth <= snapshot.innerWidth,
    `${label}: body horizontal overflow (body.scrollWidth=${snapshot.bodyScrollWidth} > innerWidth=${snapshot.innerWidth})`
  );
}

function assertRectWithinViewport(
  rect: ViewportRect,
  viewport: Pick<CompactViewportSnapshot, 'innerWidth' | 'innerHeight'>,
  name: string
): void {
  assert(
    rect.left >= -0.5 && rect.right <= viewport.innerWidth + 0.5,
    `${name} overflows horizontal viewport (${rect.left.toFixed(1)}..${rect.right.toFixed(1)} outside 0..${viewport.innerWidth})`
  );
  assert(
    rect.top >= -0.5 && rect.bottom <= viewport.innerHeight + 0.5,
    `${name} overflows vertical viewport (${rect.top.toFixed(1)}..${rect.bottom.toFixed(1)} outside 0..${viewport.innerHeight})`
  );
}

function assertRightRailClear(
  snapshot: Pick<CompactViewportSnapshot, 'innerWidth' | 'innerHeight' | 'rightRail' | 'rightRailControls' | 'timeline' | 'dock'>,
  label: string
): void {
  assert(snapshot.rightRail !== null, `${label}: #right-rail is missing`);
  assert(snapshot.rightRailControls.length > 0, `${label}: #right-rail has no visible controls`);
  assertRectWithinViewport(snapshot.rightRail, snapshot, `${label}: #right-rail`);
  for (const control of snapshot.rightRailControls) {
    assertRectWithinViewport(control.rect, snapshot, `${label}: #right-rail control ${control.id}`);
    if (snapshot.timeline) {
      assert(!rectsIntersect(control.rect, snapshot.timeline), `${label}: #right-rail control ${control.id} overlaps bottom timeline`);
    }
    if (snapshot.dock) {
      assert(!rectsIntersect(control.rect, snapshot.dock), `${label}: #right-rail control ${control.id} overlaps bottom dock`);
    }
  }
  if (snapshot.timeline) {
    assert(!rectsIntersect(snapshot.rightRail, snapshot.timeline), `${label}: #right-rail overlaps bottom timeline`);
  }
  if (snapshot.dock) {
    assert(!rectsIntersect(snapshot.rightRail, snapshot.dock), `${label}: #right-rail overlaps bottom dock`);
  }
}

function assertRouteStripLayout(
  snapshot: Pick<CompactViewportSnapshot, 'innerWidth' | 'innerHeight' | 'rightRail' | 'routeStrip' | 'routeSummary' | 'routeTools' | 'routeProfile'>,
  sheet: 'peek' | 'expanded',
  label: string
): void {
  assert(snapshot.routeStrip !== null, `${label}: #route-strip is missing`);
  assert(snapshot.routeSummary !== null, `${label}: .route-summary is missing`);
  assert(snapshot.routeTools !== null, `${label}: .route-tools is missing`);
  assertRectWithinViewport(snapshot.routeStrip, snapshot, `${label}: #route-strip`);
  assertRectWithinViewport(snapshot.routeSummary, snapshot, `${label}: .route-summary`);
  assertRectWithinViewport(snapshot.routeTools, snapshot, `${label}: .route-tools`);
  assert(
    snapshot.routeSummary.left >= snapshot.routeStrip.left - 0.5 && snapshot.routeSummary.right <= snapshot.routeStrip.right + 0.5,
    `${label}: .route-summary overflows #route-strip`
  );
  assert(
    snapshot.routeTools.left >= snapshot.routeStrip.left - 0.5 && snapshot.routeTools.right <= snapshot.routeStrip.right + 0.5,
    `${label}: .route-tools overflows #route-strip`
  );
  assert(!rectsIntersect(snapshot.routeSummary, snapshot.routeTools), `${label}: .route-summary overlaps .route-tools`);
  if (snapshot.rightRail) {
    assert(!rectsIntersect(snapshot.routeStrip, snapshot.rightRail), `${label}: #route-strip overlaps #right-rail`);
  }
  if (sheet === 'peek') {
    assert(snapshot.routeProfile === null, `${label}: #route-profile should be hidden in peek state`);
  } else {
    assert(snapshot.routeProfile !== null, `${label}: #route-profile is missing in expanded state`);
    assert(snapshot.routeProfile.height >= 100, `${label}: #route-profile height is ${snapshot.routeProfile.height.toFixed(1)}px (< 100px)`);
    assertRectWithinViewport(snapshot.routeProfile, snapshot, `${label}: #route-profile`);
  }
}

async function settleFrames(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>(resolveFrame => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
  }));
}

async function readSnapshot(page: Page): Promise<CompactViewportSnapshot> {
  return page.evaluate(() => {
    // Named functions inside page.evaluate are rewritten by tsx/esbuild to call __name, which the page does not define.
    const targets = [
      ['rightRail', '#right-rail'],
      ['timeline', '#clock'],
      ['dock', '#map-dock'],
      ['pointSummary', '#point-summary'],
      ['siteSearchPanel', '#site-search-panel'],
      ['routeStrip', '#route-strip'],
      ['routeSummary', '.route-summary'],
      ['routeTools', '.route-tools'],
      ['routeProfile', '#route-profile']
    ] as const;
    const boxes = {
      rightRail: null, timeline: null, dock: null, pointSummary: null,
      siteSearchPanel: null, routeStrip: null, routeSummary: null, routeTools: null, routeProfile: null
    } as Record<(typeof targets)[number][0], ViewportRect | null>;
    for (const [name, selector] of targets) {
      const el = document.querySelector(selector);
      if (!el || (el as HTMLElement).hidden) continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      boxes[name] = { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    }
    const rightRailControls: Array<{ id: string; rect: ViewportRect }> = [];
    for (const child of Array.from(document.querySelectorAll('#right-rail > *'))) {
      const target = child;
      if (!target || (target as HTMLElement).hidden) continue;
      const style = getComputedStyle(target);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const r = target.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      rightRailControls.push({
        id: child.id || child.className || child.tagName,
        rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
      });
    }
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      documentScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      rightRailControls,
      ...boxes
    };
  });
}

async function assertLayersTitlesWhole(page: Page, tag: string, timeoutMs: number): Promise<void> {
  await page.locator('#layers-open').tap();
  await page.locator('#layers-sheet').waitFor({ state: 'visible', timeout: timeoutMs });
  await settleFrames(page);
  const layersOpen = await readSnapshot(page);
  assertNoHorizontalOverflow(layersOpen, `${tag} Layers sheet open`);
  const titles = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#layers-sheet .layers-tile-title')].map(el => ({
    text: el.textContent?.trim() ?? '',
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth
  })));
  assert(titles.length > 0, `${tag} Layers sheet: no .layers-tile-title found`);
  const clipped = titles.filter(t => t.scrollWidth > t.clientWidth).map(t => `${t.text} (${t.scrollWidth}>${t.clientWidth})`);
  assert(clipped.length === 0, `${tag} Layers sheet clipped titles: ${clipped.join(', ')}`);
  await page.keyboard.press('Escape');
  await page.locator('#layers-sheet').waitFor({ state: 'hidden', timeout: timeoutMs });
  await settleFrames(page);
}

function buildRouteUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set('route', encodeRoute(COMPACT_ROUTE_POINTS));
  return url.href;
}

async function verifyViewport(browser: Browser, baseUrl: string, viewport: { width: number; height: number }, timeoutMs: number, pageErrors: string[]): Promise<void> {
  const tag = `${viewport.width}x${viewport.height}`;
  const context = await browser.newContext({
    viewport,
    hasTouch: true,
    isMobile: true,
    locale: 'en-GB'
  });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(`[${tag}] ${error.message}`));
  try {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await page.locator('.ck-track').waitFor({ state: 'visible', timeout: timeoutMs });
    await page.locator('.ck-chip').first().waitFor({ state: 'visible', timeout: timeoutMs });
    await page.locator('#right-rail').waitFor({ state: 'visible', timeout: timeoutMs });
    await settleFrames(page);

    const isCoarse = await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches);
    assert(isCoarse, `${tag}: expected coarse-pointer media query to match`);

    // 1. Map load state: zero horizontal overflow, #right-rail clear of the Clock, and a 44 px day target distinct from the hour tape (#1038, #1394).
    const mapLoad = await readSnapshot(page);
    assertNoHorizontalOverflow(mapLoad, `${tag} map load`);
    assertRightRailClear(mapLoad, `${tag} map load`);
    const chipPad = await page.evaluate(() => {
      const chip = document.querySelector('.ck-chip');
      if (!chip) return { found: false as const, hit: false, pad: false, clear: false, target: 'missing' };
      const r = chip.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      const target = document.elementFromPoint(x, y), tape = document.elementFromPoint(x, y - 23);
      return {
        found: true as const,
        hit: target === chip || chip.contains(target),
        pad: [-21.5, 21.5].every(dy => chip.contains(document.elementFromPoint(x, y + dy))),
        clear: !!tape?.closest('.ck-tape'),
        target: target ? `${target.tagName.toLowerCase()}${target.className ? `.${target.className}` : ''}` : 'null'
      };
    });
    assert(chipPad.found, `${tag} map load: .ck-chip is missing`);
    assert(chipPad.hit, `${tag} map load: the centre of .ck-chip hit ${chipPad.target}`);
    assert(chipPad.pad, `${tag} map load: day target misses its 44 px span`);
    assert(chipPad.clear, `${tag} map load: hour tape misses the top edge of the day target`);

    // 1b. Layers sheet open state: every layer tile title reads in full beside the Experimental badge (#2020).
    await assertLayersTitlesWhole(page, tag, timeoutMs);

    // 2. PointCard open state: tap map center away from right rail/dock.
    const mapBox = await page.locator('#map').boundingBox();
    assert(mapBox !== null, `${tag}: #map has no layout box`);
    await page.touchscreen.tap(Math.round(mapBox.x + mapBox.width * 0.4), Math.round(mapBox.y + mapBox.height * 0.35));
    await page.locator('#point-summary').waitFor({ state: 'visible', timeout: timeoutMs });
    await settleFrames(page);
    const pointOpen = await readSnapshot(page);
    assertNoHorizontalOverflow(pointOpen, `${tag} PointCard open`);
    assert(await page.locator('#point-summary .point-day').count() === 0, `${tag} duplicate hour selector`);
    assert(await page.locator('#clock [role="slider"]').count() === 1, `${tag} missing hour selector`);
    assert(pointOpen.pointSummary !== null, `${tag} PointCard open: #point-summary is missing`);
    assertRectWithinViewport(pointOpen.pointSummary, pointOpen, `${tag} PointCard open: #point-summary`);

    if (viewport.width === 320) {
      await page.setViewportSize({ width: 568, height: 320 });
      await page.locator('.point-more summary').tap();
      const menu = page.locator('.point-more-body');
      await menu.waitFor({ state: 'visible', timeout: timeoutMs });
      for (const size of [{ width: 568, height: 320 }, viewport]) {
        await page.setViewportSize(size);
        await settleFrames(page);
        const bounds = await menu.evaluate(el => el.getBoundingClientRect().toJSON() as ViewportRect);
        assertRectWithinViewport(bounds, { innerWidth: size.width, innerHeight: size.height }, 'More after rotation');
      }
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden', timeout: timeoutMs });
    }
    const grip = page.locator('.sh-place > .sh-grip');
    await grip.tap();
    const info = page.locator('#point-info-trigger');
    await info.tap();
    const details = page.locator('#point-settings[open]');
    assert(await details.isVisible(), `${tag}: Point details did not open`);
    await info.tap();
    const box = await grip.boundingBox();
    assert(box, `${tag}: Windgram grip is missing`);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await settleFrames(page);
    assert(await details.count() === 0, `${tag}: Windgram grip opened Point details`);
    assert(await page.locator('#point-summary').isVisible(), `${tag}: Windgram grip did not return to the summary`);
    await page.locator('#point-close').tap();
    await page.locator('#point-summary').waitFor({ state: 'hidden', timeout: timeoutMs });
    await settleFrames(page);

    // 3. SiteSearchBox open state.
    await page.locator('#site-search-open').tap();
    await page.locator('#site-search-panel').waitFor({ state: 'visible', timeout: timeoutMs });
    await settleFrames(page);
    const searchOpen = await readSnapshot(page);
    assertNoHorizontalOverflow(searchOpen, `${tag} SiteSearchBox open`);
    assert(searchOpen.siteSearchPanel !== null, `${tag} SiteSearchBox open: #site-search-panel is missing`);
    assertRectWithinViewport(searchOpen.siteSearchPanel, searchOpen, `${tag} SiteSearchBox open: #site-search-panel`);
    await page.keyboard.press('Escape');
    await page.locator('#site-search-panel').waitFor({ state: 'hidden', timeout: timeoutMs });

    // 4. Populated 2-hour RoutePlanner task: load via ?route= so the profile populates deterministically.
    await page.goto(buildRouteUrl(baseUrl), { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await page.locator('#route-strip').waitFor({ state: 'visible', timeout: timeoutMs });
    await page.waitForFunction(() => {
      const dist = document.querySelector('.route-distance')?.textContent?.trim() ?? '';
      return dist.length > 0 && dist !== '…' && document.querySelector('#route-profile svg') !== null;
    }, undefined, { timeout: timeoutMs });
    await settleFrames(page);

    // Initial state from ?route= is expanded ('half') with RouteProfileChart mounted and coarse-pointer Add tool shown.
    const initialSheet = await page.locator('#route-strip').getAttribute('data-sheet');
    assert(initialSheet !== 'peek', `${tag}: expected route strip to open expanded, got data-sheet=${initialSheet}`);
    assert(await page.locator('.route-summary').getAttribute('aria-expanded') === 'true', `${tag}: .route-summary aria-expanded is not true`);
    assert(await page.locator('.route-tool.route-touch').isVisible(), `${tag}: coarse-pointer .route-tool.route-touch is not visible`);
    const routeExpanded = await readSnapshot(page);
    assertNoHorizontalOverflow(routeExpanded, `${tag} RoutePlanner expanded`);
    assertRightRailClear(routeExpanded, `${tag} RoutePlanner expanded`);
    assertRouteStripLayout(routeExpanded, 'expanded', `${tag} RoutePlanner expanded`);

    // Sensitivity row stays mounted across +15m re-reads and overlays its preview over the chart without shifting the strip or chart (#938).
    await page.locator('.route-sensitivity').waitFor({ state: 'visible', timeout: timeoutMs });
    await settleFrames(page);
    const beforeSens = await readSnapshot(page);
    const beforeChart = await page.locator('.route-profile').boundingBox();
    assert(beforeSens.routeStrip !== null && beforeChart !== null, `${tag}: missing strip or chart box before sensitivity checks`);
    const stepLater = page.locator('[aria-label="15 minutes later"]');
    if (await stepLater.isEnabled()) {
      await stepLater.tap();
      const duringStrip = await page.locator('#route-strip').boundingBox();
      const duringChart = await page.locator('.route-profile').boundingBox();
      assert(duringStrip !== null && Math.abs(duringStrip.y - beforeSens.routeStrip.top) <= 1, `${tag}: #route-strip top shifted on +15m tap (${beforeSens.routeStrip.top.toFixed(1)} -> ${duringStrip?.y.toFixed(1)})`);
      assert(duringChart !== null && Math.abs(duringChart.y - beforeChart.y) <= 1 && Math.abs(duringChart.height - beforeChart.height) <= 1, `${tag}: .route-profile box shifted on +15m tap`);
      await page.waitForFunction(() => document.querySelector('.route-sensitivity')?.getAttribute('aria-busy') !== 'true', undefined, { timeout: timeoutMs });
      await settleFrames(page);
    }
    const availablePill = page.locator('.route-sens-pill:not(:disabled)').first();
    if (await availablePill.count() > 0) {
      await availablePill.tap();
      await page.locator('.route-sensitivity > .route-sens-preview').waitFor({ state: 'visible', timeout: timeoutMs });
      await settleFrames(page);
      const previewStrip = await page.locator('#route-strip').boundingBox();
      const previewChart = await page.locator('.route-profile').boundingBox();
      assert(previewStrip !== null && Math.abs(previewStrip.y - beforeSens.routeStrip.top) <= 1, `${tag}: #route-strip top shifted on sensitivity pill tap (${beforeSens.routeStrip.top.toFixed(1)} -> ${previewStrip?.y.toFixed(1)})`);
      assert(previewChart !== null && Math.abs(previewChart.y - beforeChart.y) <= 1 && Math.abs(previewChart.height - beforeChart.height) <= 1, `${tag}: .route-profile box shifted on sensitivity pill tap`);
      await availablePill.tap();
      await page.locator('.route-sens-preview').waitFor({ state: 'hidden', timeout: timeoutMs });
    }

    // Tap .route-summary (on .route-distance to avoid .route-verdict's stopPropagation hint) -> toggles to peek.
    await page.locator('.route-summary .route-distance').tap();
    await page.waitForFunction(() => document.querySelector('#route-strip')?.getAttribute('data-sheet') === 'peek', undefined, { timeout: timeoutMs });
    await settleFrames(page);
    assert(await page.locator('.route-summary').getAttribute('aria-expanded') === 'false', `${tag}: .route-summary aria-expanded did not become false in peek`);
    assert(await page.locator('.route-grip').isVisible(), `${tag}: .route-grip is not visible in peek state`);
    const routePeek = await readSnapshot(page);
    assertNoHorizontalOverflow(routePeek, `${tag} RoutePlanner peek`);
    assertRightRailClear(routePeek, `${tag} RoutePlanner peek`);
    assertRouteStripLayout(routePeek, 'peek', `${tag} RoutePlanner peek`);

    // Tap .route-summary again -> toggles back to expanded RouteProfileChart cleanly.
    await page.locator('.route-summary .route-distance').tap();
    await page.waitForFunction(() => {
      const strip = document.querySelector('#route-strip');
      return strip !== null && strip.getAttribute('data-sheet') !== 'peek' && document.querySelector('#route-profile svg') !== null;
    }, undefined, { timeout: timeoutMs });
    await settleFrames(page);
    assert(await page.locator('.route-summary').getAttribute('aria-expanded') === 'true', `${tag}: .route-summary aria-expanded did not return to true`);
    const routeReexpanded = await readSnapshot(page);
    assertNoHorizontalOverflow(routeReexpanded, `${tag} RoutePlanner re-expanded`);
    assertRightRailClear(routeReexpanded, `${tag} RoutePlanner re-expanded`);
    assertRouteStripLayout(routeReexpanded, 'expanded', `${tag} RoutePlanner re-expanded`);
  } finally {
    await context.close();
  }
}

/** Top controls that are shown but whose centre takes no tap, and whether `required` ones are all shown. */
async function coveredTopControls(page: Page, required: readonly string[]): Promise<string[]> {
  return page.evaluate(([selectors, needed]) => selectors.flatMap(selector => {
    const control = document.querySelector(selector);
    const box = control?.getBoundingClientRect();
    if (!control || !box?.width || !control.checkVisibility({ visibilityProperty: true })) return needed.includes(selector) ? [`${selector} hidden`] : [];
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit && control.contains(hit) ? [] : [`${selector} under ${hit ? `${hit.tagName.toLowerCase()}.${hit.classList[0] ?? ''}` : 'nothing'}`];
  }), [TOP_CONTROLS, required] as const);
}

/** Every top control shows and takes its tap on the map; with a place open the narrowest screen keeps Route and the model, and none is covered. */
async function verifyLargeText(browser: Browser, baseUrl: string, viewport: { width: number; height: number }, timeoutMs: number, pageErrors: string[]): Promise<void> {
  const tag = `${viewport.width}x${viewport.height}`;
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, locale: 'en-GB' });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(`[${tag}] ${error.message}`));
  try {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await page.locator('.ck-track').waitFor({ state: 'visible', timeout: timeoutMs });
    await page.locator('#map-dock .sh-dock').waitFor({ state: 'visible', timeout: timeoutMs });
    await settleFrames(page);
    const map = await readSnapshot(page);
    assertNoHorizontalOverflow(map, `${tag} map load`);
    const idle = await coveredTopControls(page, TOP_CONTROLS);
    assert(idle.length === 0, `${tag} map load: ${idle.join(', ')}`);
    if (viewport.width === 360) await assertLayersTitlesWhole(page, tag, timeoutMs);
    const mapBox = await page.locator('#map').boundingBox();
    assert(mapBox !== null, `${tag}: #map has no layout box`);
    // A tap while the map still loads opens nothing: tap again until the place opens.
    const summary = page.locator('#point-summary');
    for (const end = Date.now() + timeoutMs; !await summary.isVisible(); ) {
      assert(Date.now() < end, `${tag}: no place opened`);
      await page.touchscreen.tap(Math.round(mapBox.x + mapBox.width * 0.4), Math.round(mapBox.y + mapBox.height * 0.35));
      await summary.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    }
    await summary.locator('.point-verdict').waitFor({ state: 'attached', timeout: timeoutMs });
    await settleFrames(page);
    const place = await coveredTopControls(page, viewport.width < 300 ? TOP_CONTROLS.slice(0, 2) : TOP_CONTROLS);
    assert(place.length === 0, `${tag} place open: ${place.join(', ')}`);
    if (viewport.width >= 300) {
      // Reserve the space a real warning button occupies even on a quiet fixture hour.
      await page.locator('.point-verdict').evaluate(el => { el.style.minHeight = '44px'; });
      await settleFrames(page);
      const covered = await coveredTopControls(page, TOP_CONTROLS);
      assert(!covered.length, `${tag} with a warning: ${covered.join(', ')}`);
      const wind = await page.locator('.sh-wind-switch').evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
      assert(wind, `${tag} wind switch covered`);
    }
    if (viewport.width < 300) for (const height of [280, 320]) {
      await page.setViewportSize({ width: 180, height });
      await settleFrames(page);
      const clear = await summary.evaluate(el => {
        const title = el.querySelector('.point-summary-title')!.getBoundingClientRect();
        const buttons = el.querySelectorAll('.point-head-tools .point-close');
        return title.width >= 90 && buttons.length === 4 && [...buttons].every(button => {
          const r = button.getBoundingClientRect();
          return r.left >= 7 && r.right + 7 <= innerWidth;
        }) && ['#route-button', '.model-selected'].every(selector => {
          const control = document.querySelector(selector)!, r = control.getBoundingClientRect();
          return control.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 1));
        });
      });
      assert(clear, `180x${height}: place title or head buttons clipped, or top row covered`);
    }
  } finally {
    await context.close();
  }
}

/**
 * Runs coarse-pointer compact-viewport smoke checks (390x844 and 320x640) and short and large-text ones (360x512, 317x508, 310x500 and 206x330) reusing the caller's
 * browser and local fixture server.
 */
export async function runCompactViewportSmoke(
  browser: Browser,
  baseUrl: string,
  timeoutMs: number,
  pageErrors: string[]
): Promise<CompactViewportCheck[]> {
  const checks: CompactViewportCheck[] = [];
  const runs = [
    ...COMPACT_VIEWPORTS.map(viewport => ({ viewport, verify: verifyViewport, what: 'coarse-pointer compact viewport stays overflow-free across map, PointCard, SiteSearch and RoutePlanner' })),
    ...LARGE_TEXT_VIEWPORTS.map(viewport => ({ viewport, verify: verifyLargeText, what: 'short screen or large text keeps Route, the model, Search, locate and Settings clear' }))
  ];
  for (const { viewport, verify, what } of runs) {
    const name = `${viewport.width}x${viewport.height} ${what}`;
    try {
      await verify(browser, baseUrl, viewport, timeoutMs, pageErrors);
      checks.push({ name, status: 'pass' });
      console.log(`PASS ${name}`);
    } catch (error) {
      const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
      checks.push({ name, status: 'fail', detail });
      console.error(`FAIL ${name}: ${detail}`);
    }
  }
  return checks;
}
