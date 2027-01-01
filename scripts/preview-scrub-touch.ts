import type { Browser } from 'playwright';
import type { ScrubMark } from './preview-scrub-marks.js';

interface TouchMark extends ScrubMark { launches?: { visible: number; fitFinal: number } }
interface Transfer { at: number; wind: boolean; received: number; finished?: number; failed?: string }

function traffic(requests: Transfer[]) {
  return {
    starts: requests.length,
    aborted: requests.filter(r => r.failed === 'net::ERR_ABORTED').length,
    failed: requests.filter(r => r.failed && r.failed !== 'net::ERR_ABORTED').length,
    unfinished: requests.filter(r => r.finished === undefined && !r.failed).length,
    partialBytes: requests.reduce((sum, r) => sum + (r.finished === undefined ? r.received : 0), 0),
    completedBytes: requests.reduce((sum, r) => sum + (r.finished ?? 0), 0)
  };
}

/** Group by start, including bytes and cancellations that arrive after the next gesture. */
export function touchAction(name: string, marks: TouchMark[], transfers: Transfer[], from: number, until: number) {
  const during = marks.filter(mark => mark.at >= from && mark.at < until);
  const start = during.find(mark => mark.name === 'pointerdown' || mark.name === 'keydown');
  const end = during.find(mark => mark.name === 'touchend') ?? start;
  if (!start || !end || start.name === 'pointerdown' && end === start) throw new Error('Missing input for ' + name);
  // The final hour can be requested again on commit. Count from the start of its last uninterrupted visit.
  const requests = during.filter(mark => mark.name === 'av:requested' && mark.frame);
  const last = requests.at(-1);
  const matches = (m: TouchMark) => m.buildId === last?.buildId && m.frame === last?.frame;
  const final = requests[requests.findLastIndex(m => !matches(m)) + 1];
  const paints = during.filter(m => m.name === 'av:painted');
  const wind = paints.filter(m => m.layer === 'wind');
  const sameVisit = (m: TouchMark) => final && matches(m) && m.at >= final.at && (m.generation ?? Infinity) >= (final.generation ?? 0);
  const painted = wind.find(sameVisit);
  const fits = during.find(m => m.name === 'av:launches' && sameVisit(m) && m.launches?.visible && m.launches.fitFinal === m.launches.visible);
  const latency = (mark?: TouchMark) => ({
    wind: painted && mark ? Math.round(painted.at - mark.at) : null,
    launches: fits && mark ? Math.round(fits.at - mark.at) : null
  });
  const api = transfers.filter(r => r.at >= from && r.at < until), spans = api.filter(r => r.wind);
  return {
    name, frame: final?.frame ?? null, buildId: final?.buildId ?? null, contactMs: Math.round(end.at - start.at),
    selectionAfterReleaseMs: final ? Math.round(final.at - end.at) : null,
    release: latency(end), selection: latency(final), fitFinal: fits?.launches?.fitFinal ?? null,
    windClears: during.filter(m => m.name === 'av:cleared' && m.layer === 'wind').length,
    windPaints: wind.map(m => m.frame), fieldPaints: paints.filter(m => m.layer === final?.layer).length,
    contact: traffic(spans.filter(r => r.at >= start.at && r.at < end.at)),
    coast: traffic(spans.filter(r => start.name === 'pointerdown' && r.at >= end.at && final && r.at < final.at)),
    wind: traffic(spans), api: traffic(api)
  };
}

/** Replay a short comparison, two flicks, a pause and adjacent pans on the v1 phone Clock. */
export async function measureTouch(browser: Browser, url: string) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const cdp = await page.context().newCDPSession(page), transfers = new Map<string, Transfer>();
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 100, downloadThroughput: 625000, uploadThroughput: 125000, connectionType: 'cellular4g' });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  cdp.on('Network.requestWillBeSent', ({ requestId, wallTime, request }) => {
    if (!request.url.includes('/v1/')) return;
    transfers.set(requestId, { at: wallTime * 1000, wind: /\/data\/f\d+\/wind\//.test(request.url), received: 0 });
  });
  cdp.on('Network.dataReceived', ({ requestId, encodedDataLength }) => {
    const r = transfers.get(requestId);
    if (r) r.received += encodedDataLength;
  });
  cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => {
    const r = transfers.get(requestId);
    if (r) r.finished = encodedDataLength;
  });
  cdp.on('Network.loadingFailed', ({ requestId, errorText }) => {
    const r = transfers.get(requestId);
    if (r) r.failed = errorText;
  });
  await page.addInitScript(() => {
    for (const type of ['keydown', 'pointerdown', 'touchend']) addEventListener(type, () => performance.mark(type), { capture: true, passive: true });
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => performance.getEntriesByName('av:presented').length > 0);
  await page.waitForTimeout(9600);
  const tape = await page.locator('.ck-tape').boundingBox();
  if (!tape) throw new Error('Missing v1 Clock');
  const y = tape.y + tape.height / 2, actions: { name: string; from: number }[] = [];
  const now = () => page.evaluate(() => performance.now());
  const step = async (name: string, run: () => Promise<void>, rest: number) => {
    actions.push({ name, from: await now() });
    await run();
    await page.waitForTimeout(rest);
  };
  const drag = (x: number, y: number, dx: number, moves: number, interval = 12, hold = false) => async () => {
    // Fixed timestamps keep release velocity independent of CDP round trips. Measure real page time above.
    let stamp = Date.now() / 1000 - 0.8;
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', i: number) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx * i / moves, y }], timestamp: hold ? undefined : stamp += 0.05
    });
    await touch('touchStart', 0);
    for (let i = 1; i <= moves; i++) {
      await touch('touchMove', i);
      await page.waitForTimeout(interval);
    }
    if (hold) await page.waitForTimeout(290);
    await touch('touchEnd', moves);
  };
  for (let i = 0; i < 3; i++) {
    await step('next', () => page.keyboard.press('ArrowRight'), 1550);
    await step('previous', () => page.keyboard.press('ArrowLeft'), 1550);
  }
  await step('forward', drag(312, y, -218, 13), 5150);
  await step('reverse', drag(94, y, 218, 13), 5150);
  await step('hold', drag(312, y, -126, 7, 12, true), 5150);
  await step('pan', drag(290, 373, -100, 10, 22), 3500);
  await step('return', drag(190, 373, 100, 10, 22), 3500);
  const { marks, origin, until } = await page.evaluate(() => ({
    origin: performance.timeOrigin, until: performance.now(),
    marks: (performance.getEntriesByType('mark') as PerformanceMark[]).map(m => ({ ...m.detail, name: m.name, at: m.startTime } as TouchMark))
  }));
  const requests = Array.from(transfers.values(), r => ({ ...r, at: r.at - origin }));
  return {
    url, browser: browser.version(),
    actions: actions.map(({ name, from }, i) => touchAction(name, marks, requests, from, actions[i + 1]?.from ?? until))
  };
}
