// `pnpm bench:scrub --url <preview url> [--touch] | --fixture [--profile full|reduced] [--steps 4] [--fast 6] [--gestures] [--out output/preview-scrub.json]`
// (docs/preview-performance.md): `--steps` presses of ArrowRight 3.5 s apart, then `--fast` presses
// 150 ms apart. A fast scrub's skipped hours report no time. `--gestures` then pans out of the
// loaded box, zooms in, zooms out and pans back, each until in-flight requests settle.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { measureTouch } from './preview-scrub-touch.js';
import { prepareFixtureData, startFixtureStack } from './fixture-stack.js';
import {
  checkFinalScrubPaint,
  checkScrubSteps,
  createRequestTracker,
  parseScrubOptions,
  scrubPaints,
  scrubUrl,
  type ScrubMark as Mark
} from './preview-scrub-marks.js';

interface WindProfile {
  reduced: boolean;
  numParticles: number;
  trailSteps: number;
  prewarmSteps: number;
}

interface DeviceProfile {
  viewport: { width: number; height: number } | null;
  devicePixelRatio: number;
  hardwareConcurrency: number | null;
  deviceMemory: number | null;
  webdriver: boolean;
  userAgent: string;
}

interface GlRendererInfo {
  renderer: string | null;
  unmaskedRenderer: string | null;
  vendor: string | null;
  unmaskedVendor: string | null;
}

interface QuietResult {
  settled: boolean;
  inFlight: number;
}

const QUIET_MS = 1_500;
const QUIET_TIMEOUT_MS = 45_000;
const FINAL_PAINT_WAIT_MS = 20_000;

async function launchBrowser(touch: boolean): Promise<Browser> {
  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
  const launchArgs = [
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : [])
  ];
  const base = {
    args: launchArgs,
    ...(proxy ? { proxy: { server: proxy, bypass: 'localhost,127.0.0.1' } } : {})
  };
  if (touch) return chromium.launch({ ...base, channel: 'chromium' });
  return chromium.launch(base).catch(() => chromium.launch({ ...base, channel: 'chrome' }));
}

async function waitForFinalRequestedPaint(page: Page, firstPressAt: number, timeoutMs: number, requireWind: boolean): Promise<void> {
  await page.waitForFunction(({ since, requireWind: needWind }) => {
    const marks = performance.getEntriesByType('mark') as PerformanceMark[];
    const requests = marks.filter(mark => mark.name === 'av:requested' && mark.startTime >= since);
    const last = requests.at(-1);
    if (!last) return false;
    const req = last.detail as { layer?: string | null; frame?: string | null; buildId?: string | null; generation?: number; view?: string } | null;
    if (!req?.frame) return false;
    const required = [...new Set([
      ...(req.layer ? [req.layer] : []),
      ...(needWind ? ['wind'] : [])
    ])];
    if (required.length === 0) return false;
    const latest = new Map<string, { name: string; at: number; frame?: string | null; buildId?: string | null; generation?: number; view?: string }>();
    for (const mark of marks) {
      if (mark.name !== 'av:painted' && mark.name !== 'av:cleared') continue;
      const detail = mark.detail as { layer?: string | null; frame?: string | null; buildId?: string | null; generation?: number; view?: string } | null;
      if (!detail?.layer) continue;
      latest.set(detail.layer, { name: mark.name, at: mark.startTime, ...detail });
    }
    return required.every(layer => {
      const entry = latest.get(layer);
      if (!entry || entry.name !== 'av:painted') return false;
      if (entry.frame !== req.frame || entry.buildId !== req.buildId) return false;
      if (req.view !== undefined && entry.view !== req.view) return false;
      if (entry.generation === 0) return false;
      return entry.at < last.startTime || entry.generation === req.generation
        || (typeof entry.generation === 'number' && entry.generation > 0 && typeof req.generation === 'number' && entry.generation < req.generation);
    });
  }, { since: firstPressAt, requireWind }, { timeout: timeoutMs }).catch(() => undefined);
}

type Options = ReturnType<typeof parseScrubOptions>;
type Data = Awaited<ReturnType<typeof prepareFixtureData>>;

/** Enough frames for the forward presses and at least eight to exercise prefetch. */
export function scrubHours(options: Options): number[] {
  return Array.from({ length: Math.max(8, options.steps + options.fast + 1) }, (_, index) => index + 1);
}

/** Start a fresh browser even when sharing the fixture with the resume smoke. */
export async function runScrub(options: Options, fixture?: { data: Data; baseUrl: string }): Promise<void> {
  const baseUrl = fixture
    ? `${fixture.baseUrl}/?lat=40&lon=-100&z=3&t=${encodeURIComponent(fixture.data.frames[0]!.validTime)}`
    : options.url!;
  const browser = await launchBrowser(options.touch), url = scrubUrl(baseUrl, options.profile);
  try {
    if (options.touch) {
      const report = await measureTouch(browser, url);
      await mkdir(dirname(options.output), { recursive: true });
      await writeFile(options.output, `${JSON.stringify(report, null, 2)}\n`);
      console.table(report.actions.map(({ name, frame, contact, coast, release, selection }) => ({
        name, frame, contact: contact.starts, coast: coast.starts, windMs: release.wind, finalWindMs: selection.wind, launchesMs: release.launches
      })));
    } else await measure(browser, options, url, fixture?.data.buildId ?? null);
  } finally {
    await browser.close();
  }
}

async function measure(browser: Browser, options: Options, targetUrl: string, expectedBuildId: string | null): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const tracker = createRequestTracker();
  page.on('request', request => tracker.onStart(request, request.url()));
  page.on('requestfinished', request => tracker.onEnd(request, request.url()));
  page.on('requestfailed', request => tracker.onEnd(request, request.url()));

  // A string, so the page runs it as written.
  await page.addInitScript({ content: `
    performance.setResourceTimingBufferSize(20000);
    window.__scrub = { long: [], frames: [] };
    new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__scrub.long.push([entry.startTime, entry.duration]); }).observe({ type: 'longtask' });
    let last = performance.now();
    requestAnimationFrame(function tick(now) { window.__scrub.frames.push([now, now - last]); last = now; requestAnimationFrame(tick); });
  ` });
  await page.goto(targetUrl, { waitUntil: 'load' });
  // Any layer's first picture: a hidden Field never presents.
  await page.waitForFunction(() => performance.getEntriesByName('av:painted').length > 0, null, { timeout: 60_000 });

  /** Waits until zero HTTP(S) requests are in flight and none have started or ended for `quietMs`. */
  const quiet = async (quietMs = QUIET_MS, timeoutMs = QUIET_TIMEOUT_MS): Promise<QuietResult> => {
    for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await page.waitForTimeout(200)) {
      if (tracker.isQuiet(quietMs)) return { settled: true, inFlight: 0 };
    }
    return { settled: tracker.isQuiet(quietMs), inFlight: tracker.inFlight() };
  };

  await quiet(QUIET_MS, 30_000);
  // The page's own hour shortcut, with nothing focused.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const presses: { at: number; kind: 'step' | 'fast' | 'reverse' }[] = [];
  for (let i = 0; i < options.steps + options.fast; i++) {
    presses.push({ at: await page.evaluate(() => performance.now()), kind: i < options.steps ? 'step' : 'fast' });
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(i < options.steps ? 3500 : 150);
  }
  if (presses.length > 0) {
    presses.push({ at: await page.evaluate(() => performance.now()), kind: 'reverse' });
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(150);
  }
  const scrubQuiet = await quiet();
  const requireWind = options.fixture || await page.evaluate(() => Boolean((window as unknown as { __avWindProfile?: unknown }).__avWindProfile));
  if (presses.length > 0) await waitForFinalRequestedPaint(page, presses[0]!.at, FINAL_PAINT_WAIT_MS, requireWind);

  const now = () => page.evaluate(() => performance.now());
  const phases: { name: string; from: number; input: number; to: number; quiet: QuietResult }[] = [];
  if (options.gestures) {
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
      const gestureQuiet = await quiet();
      phases.push({ name, from, input, to: await now(), quiet: gestureQuiet });
    }
  }

  const { marks, requests, long, frames, windProfile, deviceProfile, glRenderer } = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    let glRenderer: GlRendererInfo = { renderer: null, unmaskedRenderer: null, vendor: null, unmaskedVendor: null };
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      glRenderer = {
        renderer: (gl.getParameter(gl.RENDERER) as string | null) ?? null,
        unmaskedRenderer: ext ? ((gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) as string | null) ?? null) : null,
        vendor: (gl.getParameter(gl.VENDOR) as string | null) ?? null,
        unmaskedVendor: ext ? ((gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) as string | null) ?? null) : null
      };
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    const nav = navigator as Navigator & { deviceMemory?: number };
    return {
      ...(window as unknown as { __scrub: { long: number[][]; frames: number[][] } }).__scrub,
      windProfile: (window as unknown as { __avWindProfile?: WindProfile }).__avWindProfile ?? null,
      deviceProfile: {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        devicePixelRatio: window.devicePixelRatio,
        hardwareConcurrency: nav.hardwareConcurrency ?? null,
        deviceMemory: nav.deviceMemory ?? null,
        webdriver: Boolean(nav.webdriver),
        userAgent: nav.userAgent
      } satisfies DeviceProfile,
      glRenderer,
      marks: performance.getEntriesByType('mark').filter(mark => mark.name.startsWith('av:')).map(mark => {
        const detail = (mark as PerformanceMark).detail as Partial<Mark> | null;
        return { name: mark.name, at: mark.startTime, layer: detail?.layer ?? null, frame: detail?.frame ?? null, buildId: detail?.buildId ?? null, view: detail?.view, generation: detail?.generation, wind: detail?.wind };
      }),
      requests: (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).map(entry => ({ at: entry.startTime, end: entry.responseEnd, url: entry.name, bytes: entry.transferSize }))
    };
  }) as {
    marks: Mark[];
    requests: { at: number; end: number; url: string; bytes: number }[];
    long: number[][];
    frames: number[][];
    windProfile: WindProfile | null;
    deviceProfile: DeviceProfile;
    glRenderer: GlRendererInfo;
  };

  const api = requests.filter(request => request.url.includes('/v1/'));
  const gestureReport = phases.map(({ name, from, input, to, quiet: gestureQuiet }) => {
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
      gesture: name, quiet: gestureQuiet, requests: hosts, kilobytes: Math.round(during.reduce((sum, request) => sum + request.bytes, 0) / 1024),
      // Hours with at least one data request.
      hours: new Set(during.flatMap(request => /\/data\/(f\d+)\//.exec(request.url)?.[1] ?? [])).size,
      lastResponseMs: Math.round(Math.max(0, ...during.filter(request => request.url.includes('/v1/')).map(request => request.end - from))), painted, cleared,
      longTaskMs: Math.round(tasks.reduce((sum, [, ms]) => sum + ms!, 0)), // Frames while the input ran: the wait after it differs by build.
      p95FrameMs: Math.round(times[Math.floor(times.length * 0.95)] ?? 0)
    };
  });

  const scrubUntil = phases[0]?.from ?? Infinity;
  const pressTimes = presses.map(press => press.at);
  const report = presses.map(({ at, kind }, index) => {
    const until = pressTimes[index + 1] ?? scrubUntil;
    const { frame, painted, wind } = scrubPaints(marks, at, until);
    const started = api.filter(request => request.at >= at && request.at < until);
    // `start-end path?query`, in ms after the press, for finding what a late layer waited on.
    const urls = started.map(request => { const { pathname, search } = new URL(request.url); return `${Math.round(request.at - at)}-${Math.round(request.end - at)} ${pathname}${search}`; });
    return { kind, frame, painted, wind, requests: started.length, urls };
  });
  const scrubSteps = checkScrubSteps(marks, pressTimes, scrubUntil);
  const finalPaint = checkFinalScrubPaint(marks, pressTimes, scrubUntil, expectedBuildId, { requireWind: options.fixture || windProfile !== null });

  if (report.some(row => row.frame === null)) console.warn('Some presses selected no new hour (the end of the forecast?); their rows are empty.');
  await mkdir(dirname(options.output), { recursive: true });
  await writeFile(options.output, `${JSON.stringify({
    url: targetUrl,
    profile: options.profile,
    fixture: options.fixture,
    expectedBuildId,
    windProfile,
    deviceProfile,
    glRenderer,
    quiet: { scrub: scrubQuiet, gestures: phases.map(phase => ({ gesture: phase.name, ...phase.quiet })) },
    scrubSteps,
    finalPaint,
    presses: report,
    gestures: gestureReport
  }, null, 2)}\n`);

  const windSummary = windProfile ? `particles=${windProfile.numParticles} trail=${windProfile.trailSteps} prewarm=${windProfile.prewarmSteps} reduced=${windProfile.reduced}` : 'wind=none';
  console.log(`profile=${options.profile} ${windSummary} gl="${glRenderer.unmaskedRenderer ?? glRenderer.renderer ?? 'none'}" final=${finalPaint.frame ?? '-'} layers=${finalPaint.paintedLayers.join(',') || 'none'} quiet=${scrubQuiet.settled} inFlight=${scrubQuiet.inFlight}`);
  for (const row of report) console.log(`${row.kind} ${row.frame ?? '-'} requests=${row.requests} ${Object.entries(row.painted).map(([layer, ms]) => `${layer}=${ms}ms`).join(' ')}${row.wind ? ` windStages=${JSON.stringify(row.wind)}` : ''}`);
  for (const row of gestureReport) console.log(`${row.gesture} requests=${JSON.stringify(row.requests)} kB=${row.kilobytes} hours=${row.hours} lastResponse=${row.lastResponseMs}ms painted=${JSON.stringify(row.painted)} cleared=${JSON.stringify(row.cleared)} longTasks=${row.longTaskMs}ms p95Frame=${row.p95FrameMs}ms`);

  const problems: string[] = [...scrubSteps.errors, ...finalPaint.errors];
  if (options.fixture && presses.length > 0 && report.every(row => row.requests === 0)) {
    problems.push('no forecast HTTP requests started during fixture scrub presses');
  }
  if (!scrubQuiet.settled) problems.push(`scrub quiet timed out with ${scrubQuiet.inFlight} in-flight requests`);
  for (const phase of phases) {
    if (!phase.quiet.settled) problems.push(`${phase.name} quiet timed out with ${phase.quiet.inFlight} in-flight requests`);
  }
  const expectReduced = options.profile === 'reduced';
  if (windProfile && windProfile.reduced !== expectReduced) {
    problems.push(`wind profile mismatch: expected ${options.profile} (reduced=${expectReduced}), observed reduced=${windProfile.reduced} (particles=${windProfile.numParticles}, trailSteps=${windProfile.trailSteps}, prewarmSteps=${windProfile.prewarmSteps})`);
  }
  if (options.fixture && windProfile === null) {
    problems.push('wind particle layer did not report an effective profile on fixture run');
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`FAIL ${problem}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = parseScrubOptions(process.argv.slice(2));
  if (!options.fixture) await runScrub(options);
  else {
    const data = await prepareFixtureData({ frameHours: scrubHours(options) });
    let stack: Awaited<ReturnType<typeof startFixtureStack>> | undefined;
    try {
      stack = await startFixtureStack(data);
      await runScrub(options, { data, baseUrl: stack.baseUrl });
    } finally {
      await stack?.close();
      await data.dispose();
    }
  }
}
