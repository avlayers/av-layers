// Forecast bytes by kind for load, three time steps and one pan against a running preview.
// Usage: pnpm bytes --url https://windy-av-preview.pages.dev/ --out output/forecast-bytes.json [--max load=1500000 --max step=300000]
// Each request counts in the phase it started in. `--max` limits a phase's wire bytes; the run fails over a
// limit or when the load shows no forecast data.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

type Phase = 'load' | 'step' | 'pan';
export interface ByteRow { phase: Phase; kind: string; requests: number; decodedBytes: number; wireBytes: number }

/** `wind`, `fine`, `overview`, `lift`, `frame-descriptor`, `samples`, `grid`, `raster`, `metadata`, or null for traffic that is not forecast data. */
export function classify(url: string): string | null {
  let path: string;
  try { path = new URL(url).pathname; } catch { return null; }
  const data = /\/v1\/models\/[^/]+\/runs\/[^/]+\/data\/[^/]+(?:\/([a-z]+)(?:-\d+)?\/\d+(?:-\d+)?)?$/.exec(path);
  if (data) return data[1] ?? 'frame-descriptor';
  if (/\/runs\/[^/]+\/samples?$/.test(path)) return 'samples';
  if (/\/runs\/[^/]+\/grid$/.test(path)) return 'grid';
  if (/^\/tiles\/.*\.webp$/.test(path)) return 'raster';
  if (/^\/v1\//.test(path)) return 'metadata';
  return null;
}

/** One message per phase whose wire bytes pass its limit. */
export function overBudget(rows: readonly ByteRow[], limits: Readonly<Partial<Record<Phase, number>>>): string[] {
  return (Object.entries(limits) as [Phase, number][]).flatMap(([phase, limit]) => {
    const total = rows.filter(row => row.phase === phase).reduce((sum, row) => sum + row.wireBytes, 0);
    return total > limit ? [`${phase}: ${total} B on the wire, limit ${limit} B`] : [];
  });
}

/** `--max phase=bytes` pairs. */
export function parseLimits(argv: readonly string[]): Partial<Record<Phase, number>> {
  const limits: Partial<Record<Phase, number>> = {};
  argv.forEach((value, index) => {
    if (value !== '--max') return;
    const [phase, bytes] = (argv[index + 1] ?? '').split('='), limit = Number(bytes);
    if ((phase !== 'load' && phase !== 'step' && phase !== 'pan') || !Number.isSafeInteger(limit) || limit < 0) throw new Error(`Invalid --max ${argv[index + 1] ?? ''}`);
    limits[phase] = limit;
  });
  return limits;
}

async function main(): Promise<void> {
  const limits = parseLimits(process.argv);
  const arg = (name: string, fallback: string) => { const index = process.argv.indexOf(name); return index < 0 ? fallback : process.argv[index + 1] ?? fallback; };
  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
  const browser = await chromium.launch(proxy ? { proxy: { server: proxy } } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const rows = new Map<string, ByteRow>(), pending: Promise<void>[] = [];
    let phase: Phase = 'load';
    const started = new WeakMap<object, Phase>();
    page.on('request', request => { started.set(request, phase); });
    page.on('requestfinished', request => {
      const kind = classify(request.url()), at = started.get(request) ?? phase;
      if (!kind) return;
      pending.push((async () => {
        // `responseBodySize` is the body as it crossed the wire; the body buffer is what the page decoded.
        const sizes = await request.sizes().catch(() => null), response = await request.response();
        if (response?.status() !== 200) return;
        const body = await response.body().catch(() => null);
        const key = `${at}:${kind}`, row = rows.get(key) ?? { phase: at, kind, requests: 0, decodedBytes: 0, wireBytes: 0 };
        row.requests++; row.wireBytes += sizes?.responseBodySize ?? 0; row.decodedBytes += body?.length ?? 0;
        rows.set(key, row);
      })());
    });
    await page.goto(arg('--url', 'http://localhost:5173/'), { waitUntil: 'load' });
    await page.waitForTimeout(12_000);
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
    await writeFile(out, `${JSON.stringify({ url: arg('--url', 'http://localhost:5173/'), heapBytes: heap, rows: table }, null, 1)}\n`);
    console.table(table);
    console.log(`JS heap ${heap ?? 'n/a'} B. Report: ${out}`);
    const problems = overBudget(table, limits);
    if (!table.some(row => row.phase === 'load' && row.kind !== 'metadata')) problems.push('load: no forecast data requested');
    if (problems.length) { for (const problem of problems) console.error(`FAIL ${problem}`); process.exitCode = 1; }
  } finally { await browser.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
