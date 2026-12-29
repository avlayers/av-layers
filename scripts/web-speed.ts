/**
 * `pnpm speed:web [--url <site>] [--device <name>]… [--place <name>]… [--requests]`: how long v1 and v2 take on a mid-range phone with a slow
 * connection and on a desktop, as tables. Without `--url` it serves the site of `pnpm build:site`. The forecasts come from the API that the
 * site was built for. The interaction measurements run with Stubai.
 * `--requests` lists what v2 has received before the first forecast, and in every step after it, with the work of the server.
 */
import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { Browser, BrowserContextOptions, CDPSession, Page } from 'playwright';
import { VERSIONS_FILE, type AppVersion } from '../packages/versions/src/index.js';
import { LAUNCH, openBrowser, openSite, SOFTWARE_3D } from './built-site.js';

interface Device {
  readonly title: string;
  readonly screen: BrowserContextOptions;
  /** Mbit/s down, a fifth of it up, and ms. */
  readonly speed: number;
  readonly latency: number;
  /** How many times slower than the CPU of this machine. */
  readonly slowdown: number;
  /** What a tap on a launch opens. */
  readonly opens: string;
}
const DEVICES: Readonly<Record<string, Device>> = {
  phone: {
    title: 'Phone, 5 Mbit/s, CPU ÷ 4',
    screen: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
    speed: 5,
    latency: 100,
    slowdown: 4,
    opens: 'Open a launch'
  },
  desktop: {
    title: 'Desktop, 50 Mbit/s',
    screen: { viewport: { width: 1440, height: 900 } },
    speed: 50,
    latency: 30,
    slowdown: 1,
    opens: 'Open a launch and its windgram'
  }
};
/** Bytes per second in a Mbit/s. */
const MEGABIT = 125_000;
const PLACES = { Utah: 'lat=40.4800&lon=-111.9000&z=10', Stubai: 'lat=47.1200&lon=11.3300&z=10.6' };
/** Visits of which the median counts. */
const VISITS = 3;
const TIMEOUT_MS = 90_000;

type AppId = 'v1' | 'v2';
/** Runs in the page. Stores when the first forecast was on the map: in v1 its layer, in v2 the layer and the verdict of every launch in view. */
function watchForecast(): void {
  const page = globalThis as { shownAt?: number };
  new PerformanceObserver(list => {
    page.shownAt ??= list.getEntriesByName('av:presented')[0]?.startTime;
  }).observe({ type: 'mark', buffered: true });
  new MutationObserver(() => {
    const marks = [...document.querySelectorAll('.mark-pin .mark')];
    const areReady = marks.length && marks.every(mark => mark.getAttribute('data-verdict') !== 'wait');
    if (areReady && document.querySelector('[data-sheet="colours"]:not([hidden])')) page.shownAt ??= performance.now();
  }).observe(document, { subtree: true, childList: true, attributeFilter: ['data-verdict', 'hidden'] });
}

/** Runs in the page. What the map of v2 still waits for. */
function missingNow(): string {
  const names = [...document.querySelectorAll('.mark-pin')].map(
    pin =>
      `${pin.getAttribute('aria-label') ?? pin.textContent}: ${pin.querySelector('.mark')?.getAttribute('data-verdict')}`
  );
  const colours = document.querySelector('[data-sheet="colours"]:not([hidden])') ? 'colours' : 'no colours';
  return [colours, `${names.length} marks`, ...names.filter(name => !/: (ok|care|no|unknown)$/.test(name))].join('; ');
}

/* ---- one page ---- */
interface Slow {
  readonly page: Page;
  readonly tools: CDPSession;
  readonly close: () => Promise<void>;
}
interface Received {
  readonly url: string;
  /** Seconds after the first request. */
  readonly start: number;
  readonly end: number;
  readonly bytes: number;
  /** What the forecast API tells of its work: whether it had the answer, its time, ms, and the parts of files that it has read. */
  readonly server: string;
}
interface Visit {
  /** First paint and first forecast, ms after the start. */
  readonly painted: number;
  readonly shown: number;
  /** Until the first forecast. */
  readonly received: readonly Received[];
  /** Until now. */
  readonly all: readonly Received[];
}
function workOf(headers: Readonly<Record<string, string>>): string {
  const of = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
  const ms = /worker;dur=([\d.]+)/.exec(of.get('server-timing') ?? '')?.[1];
  return ms ? `${of.get('x-av-response-cache')}, ${Math.round(Number(ms))} ms, ${of.get('x-av-r2-reads')} reads` : '';
}
/** Opens an address for the first time. */
async function visit(
  browser: Browser,
  { screen, speed, latency, slowdown }: Device,
  url: string
): Promise<Slow & Visit> {
  const context = await browser.newContext(screen);
  await context.addInitScript(watchForecast);
  const page = await context.newPage();
  const tools = await context.newCDPSession(page);
  const sent = new Map<string, { readonly url: string; readonly at: number }>();
  let first = 0;
  const work = new Map<string, string>();
  const received: Received[] = [];
  tools.on('Network.requestWillBeSent', ({ requestId, request, timestamp }) => {
    first ||= timestamp;
    sent.set(requestId, { url: request.url, at: timestamp });
  });
  tools.on('Network.responseReceivedExtraInfo', ({ requestId, headers }) => {
    work.set(requestId, workOf(headers));
  });
  tools.on('Network.loadingFinished', ({ requestId, timestamp, encodedDataLength: bytes }) => {
    const own = sent.get(requestId);
    const server = work.get(requestId) ?? '';
    if (own) received.push({ url: own.url, start: own.at - first, end: timestamp - first, bytes, server });
  });
  await tools.send('Network.enable');
  await tools.send('Network.emulateNetworkConditions', {
    offline: false,
    latency,
    downloadThroughput: speed * MEGABIT,
    uploadThroughput: (speed * MEGABIT) / 5
  });
  await tools.send('Emulation.setCPUThrottlingRate', { rate: slowdown });
  await page.goto(url, { waitUntil: 'commit' });
  const shown = await page
    .waitForFunction(() => (globalThis as { shownAt?: number }).shownAt, undefined, {
      polling: 100,
      timeout: TIMEOUT_MS
    })
    .catch(async () => {
      throw new Error(`No forecast on ${url}: ${await page.evaluate(missingNow)}`);
    });
  const untilShown = [...received];
  const painted = await page.evaluate(
    () => performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? NaN
  );
  return {
    page,
    tools,
    close: () => context.close(),
    painted,
    shown: (await shown.jsonValue()) ?? NaN,
    received: untilShown,
    all: received
  };
}
/** Clicks a control in the page. Returns the time until its result is drawn, ms. */
const click = (page: Page, control: string, result: string): Promise<number> =>
  page.evaluate(
    async ([target, sign, limit]) => {
      const start = performance.now();
      document.querySelector<HTMLElement>(target)!.click();
      while (!document.querySelector(sign)) {
        if (performance.now() - start > limit) throw new Error(`No ${sign}`);
        await new Promise(requestAnimationFrame);
      }
      await new Promise(requestAnimationFrame);
      return performance.now() - start;
    },
    [control, result, TIMEOUT_MS] as const
  );
/** Presses a key for another hour. Returns the time until the map has its layer and the verdict of every launch, ms. */
const change = (page: Page, key: string): Promise<number> =>
  page.evaluate(
    async ([pressed, limit]) => {
      const start = performance.now();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: pressed, bubbles: true }));
      do {
        if (performance.now() - start > limit) throw new Error(`No forecast after ${pressed}`);
        await new Promise(requestAnimationFrame);
      } while (document.querySelector('.key[data-wait], .mark-pin [data-verdict="wait"]'));
      return performance.now() - start;
    },
    [key, TIMEOUT_MS] as const
  );
/** The work of the app in a frame. The rest is done by the GPU of a real device, and by the CPU of a machine without one. */
const OWN_WORK: ReadonlySet<string> = new Set(['ScriptDuration', 'RecalcStyleDuration', 'LayoutDuration']);
/** Time of scripts, styles and layout for one press of a key, ms. */
async function perPress({ page, tools }: Slow, key: string, times: number): Promise<number> {
  const busy = async (): Promise<number> => {
    const { metrics } = await tools.send('Performance.getMetrics');
    return metrics.reduce((sum, { name, value }) => (OWN_WORK.has(name) ? sum + value * 1000 : sum), 0);
  };
  await tools.send('Performance.enable');
  const before = await busy();
  for (let i = 0; i < times; i++) {
    await page.keyboard.press(key);
    await page.waitForTimeout(60);
  }
  return ((await busy()) - before) / times;
}

/* ---- the table ---- */
type Row = readonly [what: string, values: Readonly<Partial<Record<AppId, string>>>];
const median = (values: readonly number[]): number => values.toSorted((a, b) => a - b)[values.length >> 1]!;
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const millis = (ms: number): string => `${Math.round(ms)} ms`;
const kilobytes = (of: readonly Received[]): number => of.reduce((sum, { bytes }) => sum + bytes, 0) / 1000;

const { values: options } = parseArgs({
  options: {
    url: { type: 'string' },
    device: { type: 'string', multiple: true, default: Object.keys(DEVICES) },
    place: { type: 'string', multiple: true, default: Object.keys(PLACES) },
    requests: { type: 'boolean', default: false }
  }
});
for (const name of options.device) if (!Object.hasOwn(DEVICES, name)) throw new Error(`Unknown device: ${name}`);
for (const name of options.place) if (!Object.hasOwn(PLACES, name)) throw new Error(`Unknown place: ${name}`);
function printRequests(what: string, received: readonly Received[]): void {
  const lines = received
    .toSorted((a, b) => a.start - b.start)
    .map(({ url, start, end, bytes, server }) => {
      const short = decodeURIComponent(url)
        .replace(/\/runs\/[^/]+\//, '/…/')
        .replace('https://', '')
        .slice(0, 150);
      return [start.toFixed(2), end.toFixed(2), Math.round(bytes / 1000), server, short].join('\t');
    });
  console.log([`${what}: from, to (s), kB, server`, ...lines].join('\n'));
}

/** What a visit needs. */
interface Test {
  readonly browser: Browser;
  readonly device: Device;
  /** The address of each app. */
  readonly apps: Readonly<Record<AppId, string>>;
}
async function visitRows({ browser, device, apps }: Test, place: string, query: string): Promise<readonly Row[]> {
  const told = async (id: AppId): Promise<readonly string[]> => {
    const all: Visit[] = [];
    for (let i = 0; i < VISITS; i++) {
      const slow = await visit(browser, device, `${apps[id]}?${query}`);
      all.push(slow);
      await slow.close();
    }
    if (options.requests && id === 'v2') printRequests(place, all[0]!.received);
    const of = (value: (one: Visit) => number): number => median(all.map(value));
    return [
      seconds(of(({ painted }) => painted)),
      seconds(of(({ shown }) => shown)),
      `${Math.round(of(({ received }) => kilobytes(received)))} kB`
    ];
  };
  const [v1, v2] = [await told('v1'), await told('v2')];
  const names = ['first paint', 'first forecast on the map', 'received until then'];
  return names.map((what, i) => [`${place}: ${what}`, { v1: v1[i]!, v2: v2[i]! }]);
}
/** What a tap or a key takes in v2. */
async function handRows({ browser, device, apps }: Test, query: string): Promise<readonly Row[]> {
  const slow = await visit(browser, device, `${apps.v2}?${query}`);
  const { page } = slow;
  /** The time of a step, and with `--requests` what it has loaded. */
  const timed = async (what: string, step: () => Promise<number>): Promise<number> => {
    const before = slow.all.length;
    const ms = await step();
    if (options.requests) printRequests(what, slow.all.slice(before));
    return ms;
  };
  /* what an earlier step still loads is not part of the next one */
  await page.waitForTimeout(8000);
  const nextHour = await timed('Next hour', () => change(page, 'ArrowRight'));
  await page.waitForTimeout(5000);
  const nextDay = await timed('Next day', () => change(page, 'PageDown'));
  await page.waitForTimeout(5000);
  const launch = await timed(device.opens, () => click(page, LAUNCH, '[data-pane-page="launch"] .sky svg'));
  await page.waitForTimeout(3000);
  const [hour, day] = [await perPress(slow, 'ArrowRight', 12), await perPress(slow, 'PageDown', 4)];
  await click(page, '[data-act="layers"]', '[data-act="layer:climb"]');
  const layers = [];
  for (const layer of ['climb', 'top', 'speed', 'cover'])
    layers.push(await click(page, `[data-act="layer:${layer}"]`, `[data-act="layer:${layer}"][aria-pressed="true"]`));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(5000);
  const relief = await timed('Open the 3D view', () =>
    click(page, '[data-act="relief"]', '.relief[data-live]:not([data-waits])')
  );
  await slow.close();
  return [
    ['Next hour on the map', { v2: millis(nextHour) }],
    ['Next day on the map', { v2: millis(nextDay) }],
    [device.opens, { v2: millis(launch) }],
    ['Next hour, scripts and layout', { v2: millis(hour) }],
    ['Next day, scripts and layout', { v2: millis(day) }],
    ['Select a layer', { v2: millis(median(layers)) }],
    ['Open the 3D view', { v2: millis(relief) }]
  ];
}
function print({ title }: Device, rows: readonly Row[]): void {
  const lines = rows.map(([what, { v1 = '', v2 = '' }]) => `| ${what} | ${v1} | ${v2} |`);
  const table = [`| ${title} | v1 | v2 |`, '|---|---:|---:|', ...lines].join('\n');
  console.log(table);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n\n`);
}

const { url: site, close } = await openSite(options.url);
const browser = await openBrowser(SOFTWARE_3D);
try {
  const versions = (await (await fetch(`${site}/${VERSIONS_FILE}`)).json()) as readonly AppVersion[];
  const addressOf = (id: AppId): string => site + versions.find(({ name }) => name === id)!.path;
  const apps = { v1: addressOf('v1'), v2: addressOf('v2') };
  for (const [name, device] of Object.entries(DEVICES)) {
    if (!options.device.includes(name)) continue;
    const test: Test = { browser, device, apps };
    const rows: Row[] = [];
    for (const [place, query] of Object.entries(PLACES))
      if (options.place.includes(place)) rows.push(...(await visitRows(test, place, query)));
    if (options.place.includes('Stubai')) rows.push(...(await handRows(test, PLACES.Stubai)));
    print(device, rows);
  }
} finally {
  await browser.close();
  await close();
}
