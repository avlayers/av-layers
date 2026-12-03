// `pnpm bench:scrub --url <preview url> [--steps 4] [--fast 6] [--out output/preview-scrub.json]`
// (docs/preview-performance.md): `--steps` presses of ArrowRight 3.5 s apart, then `--fast` presses
// 150 ms apart. A fast scrub's skipped hours report no time.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => { const index = args.indexOf(name); return index < 0 ? fallback : args[index + 1]!; };
if (!args.includes('--url')) throw new Error('Usage: pnpm bench:scrub --url <preview url>');
const url = new URL(option('--url', ''));
const steps = Number(option('--steps', '4')), fast = Number(option('--fast', '6')), output = resolve(option('--out', 'output/preview-scrub.json'));
if (!Number.isInteger(steps) || !Number.isInteger(fast) || steps < 0 || fast < 0 || steps + fast < 1) throw new Error('Invalid scrub options');
url.searchParams.set('benchObserver', '1');

type Mark = { name: string; at: number; layer: string | null; frame: string | null };
const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'], ...(proxy ? { proxy: { server: proxy, bypass: 'localhost,127.0.0.1' } } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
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
  const { marks, requests } = await page.evaluate(() => ({
    marks: performance.getEntriesByType('mark').filter(mark => mark.name.startsWith('av:')).map(mark => {
      const detail = (mark as PerformanceMark).detail as { layer?: string | null; frame?: string | null } | null;
      return { name: mark.name, at: mark.startTime, layer: detail?.layer ?? null, frame: detail?.frame ?? null };
    }),
    requests: (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(entry => entry.name.includes('/v1/')).map(entry => ({ at: entry.startTime, end: entry.responseEnd, url: entry.name }))
  })) as { marks: Mark[]; requests: { at: number; end: number; url: string }[] };
  const report = presses.map((at, index) => {
    const until = presses[index + 1] ?? Infinity;
    const frame = marks.find(mark => mark.name === 'av:requested' && mark.at >= at && mark.at < until)?.frame ?? null;
    const painted: Record<string, number> = {};
    for (const mark of marks) {
      if (mark.name !== 'av:painted' || mark.frame !== frame || mark.at < at || mark.layer === null || mark.layer in painted) continue;
      painted[mark.layer] = Math.round(mark.at - at);
    }
    const started = requests.filter(request => request.at >= at && request.at < until);
    // `start-end path?query`, in ms after the press, for finding what a late layer waited on.
    const urls = started.map(request => { const { pathname, search } = new URL(request.url); return `${Math.round(request.at - at)}-${Math.round(request.end - at)} ${pathname}${search}`; });
    return { kind: index < steps ? 'step' : 'fast', frame, painted, requests: started.length, urls };
  });
  if (report.some(row => row.frame === null)) console.warn('Some presses selected no new hour (the end of the forecast?); their rows are empty.');
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify({ url: url.href, presses: report }, null, 2)}\n`);
  for (const row of report) console.log(`${row.kind} ${row.frame ?? '-'} requests=${row.requests} ${Object.entries(row.painted).map(([layer, ms]) => `${layer}=${ms}ms`).join(' ')}`);
} finally { await browser.close(); }
