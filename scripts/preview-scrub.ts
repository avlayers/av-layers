// `pnpm bench:scrub --url <preview url> [--steps 4] [--fast 6] [--gestures] [--out output/preview-scrub.json]`
// (docs/preview-performance.md): `--steps` presses of ArrowRight 3.5 s apart, then `--fast` presses
// 150 ms apart. A fast scrub's skipped hours report no time. `--gestures` then pans out of the
// loaded box, zooms in, zooms out and pans back, each until requests stop.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => { const index = args.indexOf(name); return index < 0 ? fallback : args[index + 1]!; };
if (!args.includes('--url')) throw new Error('Usage: pnpm bench:scrub --url <preview url>');
const url = new URL(option('--url', ''));
const steps = Number(option('--steps', '4')), fast = Number(option('--fast', '6')), output = resolve(option('--out', 'output/preview-scrub.json'));
const gestures = args.includes('--gestures');
if (!Number.isInteger(steps) || !Number.isInteger(fast) || steps < 0 || fast < 0 || steps + fast + Number(gestures) < 1) throw new Error('Invalid scrub options');
url.searchParams.set('benchObserver', '1');

type Mark = { name: string; at: number; layer: string | null; frame: string | null };
const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'], ...(proxy ? { proxy: { server: proxy, bypass: 'localhost,127.0.0.1' } } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  // A string, so the page runs it as written.
  await page.addInitScript({ content: `
    performance.setResourceTimingBufferSize(20000);
    window.__scrub = { long: [], frames: [] };
    new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__scrub.long.push([entry.startTime, entry.duration]); }).observe({ type: 'longtask' });
    let last = performance.now();
    requestAnimationFrame(function tick(now) { window.__scrub.frames.push([now, now - last]); last = now; requestAnimationFrame(tick); });
  ` });
  await page.goto(url.href, { waitUntil: 'load' });
  // Any layer's first picture: a hidden Field never presents.
  await page.waitForFunction(() => performance.getEntriesByName('av:painted').length > 0, null, { timeout: 60_000 });
  await page.waitForTimeout(5000);
  // The page's own hour shortcut, not the timeline rail's, which stops at the end of the day.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const presses: number[] = [];
  for (let i = 0; i < steps + fast; i++) {
    presses.push(await page.evaluate(() => performance.now()));
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(i < steps ? 3500 : 150);
  }
  await page.waitForTimeout(6000);
  const now = () => page.evaluate(() => performance.now());
  /** Waits until no request has started or ended for 1.5 s. */
  const quiet = async () => {
    for (const deadline = Date.now() + 45_000; Date.now() < deadline; await page.waitForTimeout(250)) {
      const [last, at] = await page.evaluate(() => [Math.max(0, ...performance.getEntriesByType('resource').map(entry => (entry as PerformanceResourceTiming).responseEnd || entry.startTime)), performance.now()]);
      if (at! - last! > 1500) return;
    }
  };
  const phases: { name: string; from: number; input: number; to: number }[] = [];
  if (gestures) {
    const { width, height } = page.viewportSize()!, x = width / 2, y = height / 2;
    const drag = async (dx: number) => { await page.mouse.move(x, y); await page.mouse.down(); for (let i = 1; i <= 20; i++) { await page.mouse.move(x + dx * i / 20, y); await page.waitForTimeout(16); } await page.mouse.up(); };
    const wheel = async (delta: number, count: number) => { await page.mouse.move(x, y); for (let i = 0; i < count; i++) { await page.mouse.wheel(0, delta); await page.waitForTimeout(60); } };
    await quiet();
    for (const [name, act] of [['pan-out', () => drag(-width * 0.4)], ['zoom-in', () => wheel(-200, 5)], ['zoom-out', () => wheel(200, 5)], ['pan-back', () => drag(width * 0.4)]] as const) {
      const from = await now();
      await act();
      const input = await now();
      // The camera stops some time after the input does.
      await page.waitForFunction(since => performance.getEntriesByName('av:settled').some(mark => mark.startTime > since), from, { timeout: 20_000 }).catch(() => undefined);
      await quiet();
      phases.push({ name, from, input, to: await now() });
    }
  }
  const { marks, requests, long, frames } = await page.evaluate(() => ({
    ...(window as unknown as { __scrub: { long: number[][]; frames: number[][] } }).__scrub,
    marks: performance.getEntriesByType('mark').filter(mark => mark.name.startsWith('av:')).map(mark => {
      const detail = (mark as PerformanceMark).detail as { layer?: string | null; frame?: string | null } | null;
      return { name: mark.name, at: mark.startTime, layer: detail?.layer ?? null, frame: detail?.frame ?? null };
    }),
    requests: (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).map(entry => ({ at: entry.startTime, end: entry.responseEnd, url: entry.name, bytes: entry.transferSize }))
  })) as { marks: Mark[]; requests: { at: number; end: number; url: string; bytes: number }[]; long: number[][]; frames: number[][] };
  const api = requests.filter(request => request.url.includes('/v1/'));
  const gestureReport = phases.map(({ name, from, input, to }) => {
    const during = requests.filter(request => request.at >= from && request.at < to), hosts: Record<string, number> = {}, painted: Record<string, number> = {}, cleared: Record<string, number> = {};
    // Data requests by chunk kind (`lift-2`, `wind`, `field-1`); other hosts by name.
    for (const request of during) { const key = /\/data\/f\d+\/([\w-]+)\//.exec(request.url)?.[1] ?? new URL(request.url).host; hosts[key] = (hosts[key] ?? 0) + 1; }
    for (const mark of marks) {
      if (mark.at < from || mark.at >= to || mark.layer === null) continue;
      if (mark.name === 'av:painted') painted[mark.layer] ??= Math.round(mark.at - from);
      if (mark.name === 'av:cleared') cleared[mark.layer] = (cleared[mark.layer] ?? 0) + 1;
    }
    const tasks = long.filter(([at]) => at! >= from && at! < to), times = frames.filter(([at]) => at! >= from && at! < input).map(([, ms]) => ms!).sort((a, b) => a - b);
    return {
      gesture: name, requests: hosts, kilobytes: Math.round(during.reduce((sum, request) => sum + request.bytes, 0) / 1024),
      // Hours with at least one data request.
      hours: new Set(during.flatMap(request => /\/data\/(f\d+)\//.exec(request.url)?.[1] ?? [])).size,
      lastResponseMs: Math.round(Math.max(0, ...during.filter(request => request.url.includes('/v1/')).map(request => request.end - from))), painted, cleared,
      longTaskMs: Math.round(tasks.reduce((sum, [, ms]) => sum + ms!, 0)), // Frames while the input ran: the wait after it differs by build.
      p95FrameMs: Math.round(times[Math.floor(times.length * 0.95)] ?? 0)
    };
  });
  const report = presses.map((at, index) => {
    const until = presses[index + 1] ?? phases[0]?.from ?? Infinity;
    const frame = marks.find(mark => mark.name === 'av:requested' && mark.at >= at && mark.at < until)?.frame ?? null;
    const painted: Record<string, number> = {};
    for (const mark of marks) {
      if (mark.name !== 'av:painted' || mark.frame !== frame || mark.at < at || mark.layer === null || mark.layer in painted) continue;
      painted[mark.layer] = Math.round(mark.at - at);
    }
    const started = api.filter(request => request.at >= at && request.at < until);
    // `start-end path?query`, in ms after the press, for finding what a late layer waited on.
    const urls = started.map(request => { const { pathname, search } = new URL(request.url); return `${Math.round(request.at - at)}-${Math.round(request.end - at)} ${pathname}${search}`; });
    return { kind: index < steps ? 'step' : 'fast', frame, painted, requests: started.length, urls };
  });
  if (report.some(row => row.frame === null)) console.warn('Some presses selected no new hour (the end of the forecast?); their rows are empty.');
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify({ url: url.href, presses: report, gestures: gestureReport }, null, 2)}\n`);
  for (const row of report) console.log(`${row.kind} ${row.frame ?? '-'} requests=${row.requests} ${Object.entries(row.painted).map(([layer, ms]) => `${layer}=${ms}ms`).join(' ')}`);
  for (const row of gestureReport) console.log(`${row.gesture} requests=${JSON.stringify(row.requests)} kB=${row.kilobytes} hours=${row.hours} lastResponse=${row.lastResponseMs}ms painted=${JSON.stringify(row.painted)} cleared=${JSON.stringify(row.cleared)} longTasks=${row.longTaskMs}ms p95Frame=${row.p95FrameMs}ms`);
} finally { await browser.close(); }
