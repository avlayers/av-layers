// Forecast bytes and requests by kind for a page load, its settling, three time steps and one pan.
// Usage: pnpm bytes --url https://windy-av-preview.pages.dev/ [--view gfs-alps] [--out output/forecast-bytes.json]
//   [--max settled=3000000] [--max-requests settled=250] [--max-draws 40]
// `first-paint` ends at the app's `av:presented` mark. `settled` ends once no API request has started or
// finished for `QUIET_MS`, or `SETTLE_CAP_MS` after first paint with `settled: false`. Each request counts in the phase it
// started in. Once settled, WebGL draw calls (not the `ANGLE_instanced_arrays` or
// `WEBGL_multi_draw` extensions) are counted for `IDLE_MS` on a still map. The run fails over a
// `--max` (wire bytes), `--max-requests` or `--max-draws` (ordinary draws per second) limit, or when the load
// shows no forecast data.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Page, type Request } from 'playwright';

const PHASES = ['first-paint', 'settled', 'step', 'pan'] as const;
type Phase = (typeof PHASES)[number];
/** `requests` counts responses from the network; `cached` counts those the browser cache served. */
export interface ByteRow { phase: Phase; kind: string; requests: number; cached: number; decodedBytes: number; wireBytes: number }
type Limits = Partial<Record<Phase, number>>;

/** Camera and model presets; each runs with `renderQuality=full` so automation draws the production profile. */
const VIEWS = {
  default: '',
  'gfs-alps': 'model=gfs&lat=46.5&lon=10&z=6',
  'icon-alps': 'model=icon-eu&lat=46.5&lon=10&z=7'
} as const;
type ViewId = keyof typeof VIEWS;

const PRESENTED_TIMEOUT_MS = 30_000, QUIET_MS = 5_000, SETTLE_CAP_MS = 60_000, IDLE_MS = 4_000;

/** `wind`, `fine`, `overview`, `lift`, `field-{layer}`, `frame-descriptor`, `samples`, `grid`, `raster`, `metadata`, or null for traffic that is not forecast data. */
export function classify(url: string): string | null {
  let path: string;
  try { path = new URL(url).pathname; } catch { return null; }
  const data = /\/v1\/models\/[^/]+\/runs\/[^/]+\/data\/[^/]+(?:\/(field-[a-z0-9-]+?|[a-z]+)(?:-\d+)?\/\d+(?:-\d+)?)?$/.exec(path);
  if (data) return data[1] ?? 'frame-descriptor';
  if (/\/runs\/[^/]+\/samples?$/.test(path)) return 'samples';
  if (/\/runs\/[^/]+\/grid$/.test(path)) return 'grid';
  if (/^\/tiles\/.*\.webp$/.test(path)) return 'raster';
  if (/^\/v1\//.test(path)) return 'metadata';
  return null;
}

/** The page URL for `view`: the preset's query on `base`, plus `renderQuality=full`. */
export function viewUrl(base: string, view: ViewId): string {
  const url = new URL(base);
  for (const [key, value] of new URLSearchParams(VIEWS[view])) url.searchParams.set(key, value);
  url.searchParams.set('renderQuality', 'full');
  return url.href;
}

/** One message per phase over its wire-byte or request limit. */
export function overBudget(rows: readonly ByteRow[], bytes: Limits, requests: Limits = {}): string[] {
  const total = (phase: Phase, field: 'wireBytes' | 'requests') => rows.filter(row => row.phase === phase).reduce((sum, row) => sum + row[field], 0);
  return [
    ...(Object.entries(bytes) as [Phase, number][]).flatMap(([phase, limit]) => total(phase, 'wireBytes') > limit ? [`${phase}: ${total(phase, 'wireBytes')} B on the wire, limit ${limit} B`] : []),
    ...(Object.entries(requests) as [Phase, number][]).flatMap(([phase, limit]) => total(phase, 'requests') > limit ? [`${phase}: ${total(phase, 'requests')} requests, limit ${limit}`] : [])
  ];
}

/** `--max phase=bytes` and `--max-requests phase=count` pairs. */
export function parseLimits(argv: readonly string[], flag: '--max' | '--max-requests' = '--max'): Limits {
  const limits: Limits = {};
  argv.forEach((value, index) => {
    if (value !== flag) return;
    const [phase, amount] = (argv[index + 1] ?? '').split('='), limit = Number(amount);
    if (!(PHASES as readonly string[]).includes(phase ?? '') || !Number.isSafeInteger(limit) || limit < 0) throw new Error(`Invalid ${flag} ${argv[index + 1] ?? ''}`);
    limits[phase as Phase] = limit;
  });
  return limits;
}

/** Counts WebGL draw calls on every context the page creates, as `window.__avDraws`. */
function countDraws(): void {
  const counts = { ordinary: 0, instanced: 0 };
  (window as unknown as { __avDraws: typeof counts }).__avDraws = counts;
  for (const proto of [globalThis.WebGL2RenderingContext?.prototype, globalThis.WebGLRenderingContext?.prototype]) {
    if (!proto) continue;
    for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'] as const) {
      const original = (proto as unknown as Record<string, ((...args: unknown[]) => unknown) | undefined>)[name];
      if (typeof original !== 'function') continue;
      const kind = name.includes('Instanced') ? 'instanced' : 'ordinary';
      Object.defineProperty(proto, name, { configurable: true, value(this: unknown, ...args: unknown[]) { counts[kind]++; return original.apply(this, args); } });
    }
  }
}

async function idleDraws(page: Page): Promise<{ ordinaryPerSecond: number; instancedPerSecond: number }> {
  const read = () => page.evaluate(() => ({ ...(window as unknown as { __avDraws: { ordinary: number; instanced: number } }).__avDraws }));
  const before = await read();
  await page.waitForTimeout(IDLE_MS);
  const after = await read(), seconds = IDLE_MS / 1000;
  return { ordinaryPerSecond: Math.round((after.ordinary - before.ordinary) / seconds), instancedPerSecond: Math.round((after.instanced - before.instanced) / seconds) };
}

async function main(): Promise<void> {
  const argv = process.argv, byteLimits = parseLimits(argv), requestLimits = parseLimits(argv, '--max-requests');
  const arg = (name: string, fallback: string) => { const index = argv.indexOf(name); return index < 0 ? fallback : argv[index + 1] ?? fallback; };
  const known = new Set(['--url', '--view', '--out', '--max', '--max-requests', '--max-draws']);
  const unknown = argv.slice(2).find((value, index, rest) => value.startsWith('--') && !known.has(value) && !known.has(rest[index - 1] ?? ''));
  if (unknown) throw new Error(`Unknown option ${unknown}`);
  const drawArg = argv.includes('--max-draws') ? argv[argv.indexOf('--max-draws') + 1] : undefined;
  const view = arg('--view', 'default') as ViewId, drawLimit = argv.includes('--max-draws') ? Number(drawArg || Number.NaN) : null;
  if (!(view in VIEWS)) throw new Error(`Unknown --view ${view}; use ${Object.keys(VIEWS).join(', ')}`);
  if (drawLimit !== null && !(Number.isSafeInteger(drawLimit) && drawLimit >= 0)) throw new Error('Invalid --max-draws');
  const url = viewUrl(arg('--url', 'http://localhost:5173/'), view);
  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
  const browser = await chromium.launch(proxy ? { proxy: { server: proxy, bypass: 'localhost,127.0.0.1' } } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(countDraws);
    const rows = new Map<string, ByteRow>(), pending: Promise<void>[] = [], started = new WeakMap<object, Phase>();
    let phase: Phase = 'first-paint', inFlight = 0, lastActivity = Date.now();
    page.on('request', request => {
      started.set(request, phase);
      if (classify(request.url())) { inFlight++; lastActivity = Date.now(); }
    });
    const settle = (request: Request) => {
      if (!classify(request.url())) return;
      inFlight = Math.max(0, inFlight - 1); lastActivity = Date.now();
    };
    page.on('requestfailed', settle);
    page.on('requestfinished', request => {
      settle(request);
      const kind = classify(request.url()), at = started.get(request) ?? phase;
      if (!kind) return;
      pending.push((async () => {
        // `responseBodySize` is the body as it crossed the wire; the body buffer is what the page decoded.
        const sizes = await request.sizes().catch(() => null), response = await request.response();
        if (response?.status() !== 200) return;
        const body = await response.body().catch(() => null);
        const key = `${at}:${kind}`, row = rows.get(key) ?? { phase: at, kind, requests: 0, cached: 0, decodedBytes: 0, wireBytes: 0 };
        const wire = sizes?.responseBodySize ?? 0;
        if (wire > 0 || !body?.length) row.requests++; else row.cached++;
        row.wireBytes += wire; row.decodedBytes += body?.length ?? 0;
        rows.set(key, row);
      })());
    });
    await page.goto(url, { waitUntil: 'load' });
    const presentedMs = await page.waitForFunction(() => performance.getEntriesByName('av:presented')[0]?.startTime ?? null, null, { timeout: PRESENTED_TIMEOUT_MS })
      .then(handle => handle.jsonValue() as Promise<number>, () => null);
    phase = 'settled';
    const settleStart = Date.now();
    while (Date.now() - settleStart < SETTLE_CAP_MS && (inFlight > 0 || Date.now() - lastActivity < QUIET_MS)) await page.waitForTimeout(250);
    const settled = inFlight === 0 && Date.now() - lastActivity >= QUIET_MS, settledMs = Math.round(await page.evaluate(() => performance.now()));
    // Draws on a map that is still loading measure loading, not idle work.
    const draws = settled ? await idleDraws(page) : null;
    phase = 'step';
    // ArrowRight steps a frame only while no input has focus, so nothing here clicks into a field.
    for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(2_500); }
    phase = 'pan';
    await page.mouse.move(720, 450); await page.mouse.down(); await page.mouse.move(420, 300, { steps: 10 }); await page.mouse.up();
    await page.waitForTimeout(5_000);
    await Promise.all(pending);
    const heap = await page.evaluate(() => (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null);
    const out = resolve(arg('--out', 'output/forecast-bytes.json')), table = [...rows.values()];
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, `${JSON.stringify({ url, view, presentedMs, settled, settledMs, idleDraws: draws, heapBytes: heap, rows: table }, null, 1)}\n`);
    console.table(table);
    for (const at of PHASES) {
      const phaseRows = table.filter(row => row.phase === at);
      console.log(`${at}: ${phaseRows.reduce((sum, row) => sum + row.requests, 0)} requests (+${phaseRows.reduce((sum, row) => sum + row.cached, 0)} cached), ${phaseRows.reduce((sum, row) => sum + row.wireBytes, 0)} B on the wire`);
    }
    console.log(`First forecast ${presentedMs === null ? 'not presented' : `${Math.round(presentedMs)} ms`}; ${settled ? 'settled' : 'still loading'} at ${settledMs} ms.`);
    console.log(`Idle draws/s: ${draws ? `${draws.ordinaryPerSecond} ordinary, ${draws.instancedPerSecond} instanced` : 'not measured'}. JS heap ${heap ?? 'n/a'} B. Report: ${out}`);
    const problems = overBudget(table, byteLimits, requestLimits);
    if (presentedMs === null) problems.push(`first-paint: no av:presented mark within ${PRESENTED_TIMEOUT_MS} ms`);
    if (!table.some(row => row.phase === 'first-paint' && row.kind !== 'metadata')) problems.push('first-paint: no forecast data requested');
    if (drawLimit !== null && !draws) problems.push(`idle: the map was still loading after ${SETTLE_CAP_MS} ms`);
    if (drawLimit !== null && draws && draws.ordinaryPerSecond > drawLimit) problems.push(`idle: ${draws.ordinaryPerSecond} ordinary draws/s, limit ${drawLimit}`);
    if (problems.length) { for (const problem of problems) console.error(`FAIL ${problem}`); process.exitCode = 1; }
  } finally { await browser.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
