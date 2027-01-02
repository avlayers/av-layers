/**
 * `pnpm live:web [--url <site>] [--place <name>]… [--shard i/n]`: opens v2 with the forecasts of the API that the site was built for, and lists what has no
 * data: launches on the map on seven days, the weeks of the list, and the pages of a launch. Fails for a map without launches, for a launch
 * without a verdict, and for a week or a page without data. One place for each model.
 */
import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { REASONS } from '@av/pilot';
import type { Browser, Page } from 'playwright';
import { LAUNCH, openBrowser, openSite, SOFTWARE_3D, sunTime, todayAt } from './built-site.js';

interface Place {
  readonly lat: number;
  readonly lon: number;
  readonly z: number;
}
const PLACES: Readonly<Record<string, Place>> = {
  Queenstown: { lat: -44.95, lon: 168.75, z: 9 },
  'South Island': { lat: -43.9, lon: 170.3, z: 7.4 },
  Hawkes: { lat: -39.7, lon: 176.9, z: 9 },
  Utah: { lat: 40.48, lon: -111.9, z: 9 },
  Virginia: { lat: 38.6, lon: -78.6, z: 9 },
  Golden: { lat: 51.3, lon: -116.9, z: 9 },
  Stubai: { lat: 47.12, lon: 11.33, z: 9.6 },
  Annecy: { lat: 45.8, lon: 6.25, z: 9.6 },
  Gudauri: { lat: 42.4, lon: 44.5, z: 9 },
  Valle: { lat: 19.1, lon: -100.1, z: 9 }
};
/** The best hour for flying, in the time of the sun. */
const HOUR = 13;
/** The link to a place at this hour today. */
function linkTo({ lat, lon, z }: Place): string {
  const t = new Date(sunTime(lon, 0, HOUR)).toISOString().replace('.000Z', 'Z');
  return `/v2/?lat=${lat}&lon=${lon}&z=${z}&t=${t}`;
}
const SCREENS = {
  desktop: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
};
/** GFS leaves out Russia, 5 km from this launch. The finer models have neither the hours before their newest run nor those after three days. */
const NOT_SERVED = 'Kazbegi, ';
/** Greatest number of launches in a line. */
const NAMED = 4;
const DAYS = 7;
const TIMEOUT_MS = 90_000;
const NO_DATA = 'No data';

/** The day controls update before the map requests a new frame for its pins. */
function selectedDay(day: number): boolean {
  const hour = document.querySelector('.weekline-days')?.getAttribute('aria-valuenow');
  const selected = document.querySelector(`[data-key-act="day:${day}"][aria-selected="true"]`);
  return !!selected || (!!hour && Math.floor(Number(hour) / 24) === day);
}
/** Presses a key where the focus is. Returns whether the app took it: the app starts to listen once it is idle, and a press before that is lost. */
const pressed = (key: string): boolean =>
  !(document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  );
/** Marks and labels on screen that are still loading. */
const BUSY = '.mark[data-verdict=wait], [aria-label*="Loading"]';
function ready({ target, busy }: { target: string; busy: string }): boolean {
  return (
    !!document.querySelector(target) &&
    ![...document.querySelectorAll(busy)].some(el => el.getBoundingClientRect().top < innerHeight)
  );
}
/** What keeps `ready` false: how many targets there are, and the names of what is still loading on screen. */
function blockers({ target, busy }: { target: string; busy: string }): string {
  const left = [...document.querySelectorAll(busy)]
    .filter(el => el.getBoundingClientRect().top < innerHeight)
    .map(el => el.getAttribute('aria-label') ?? el.className);
  return `${document.querySelectorAll(target).length} targets, ${left.length} loading${left.length ? `: ${left.slice(0, 4).join(' | ')}` : ''}`;
}
/** The status chip says so after the last hour of the maps. */
const isMapOver = async (page: Page): Promise<boolean> =>
  (await page.locator('.signal [data-act^="day:"]').count()) > 0;
/** The labels of the launches on the map, by verdict. */
type Marks = Readonly<Record<string, readonly string[]>>;
const marksOn = (page: Page): Promise<Marks> =>
  page.evaluate(() => {
    const marks: Record<string, string[]> = {};
    for (const pin of document.querySelectorAll('.mark-pin[data-mark^="pin:"]')) {
      const verdict = pin.querySelector('.mark')?.getAttribute('data-verdict') ?? 'point';
      (marks[verdict] ??= []).push(pin.getAttribute('aria-label') ?? '');
    }
    return marks;
  });
/** What the status chip says is missing. */
const statusOn = (page: Page): Promise<string> =>
  page.evaluate(() => document.querySelector('.signal button')?.getAttribute('aria-label') ?? 'no status');
/** Labels of what has no data, without repeats. */
const blanksOn = (page: Page, within: string): Promise<readonly string[]> =>
  page.evaluate(
    ([root, text]) => {
      const labels = [...document.querySelectorAll(`:is(${root}) *`)].flatMap(el => {
        const label = el.getAttribute('aria-label');
        if (label?.includes(text)) return [label];
        const own = [...el.childNodes].some(node => node.nodeType === 3 && node.textContent!.trim() === text);
        return own ? [`${el.closest('[data-section]')?.getAttribute('data-section') ?? ''}: ${text}`] : [];
      });
      return [...new Set(labels)];
    },
    [within, NO_DATA] as const
  );

const faults: string[] = [];
const lines: string[] = [];
/** The reasons in the labels of launches, the most frequent first. */
function reasonsIn(labels: readonly string[]): string {
  const counts = Object.values(REASONS)
    .map(({ name }) => [name, labels.filter(label => label.includes(`, ${name}`)).length] as const)
    .filter(([, count]) => count);
  const told = counts.sort(([, a], [, b]) => b - a).map(([name, count]) => `${name} ${count}`);
  return told.length ? ` (${[...new Set(told)].join(', ')})` : '';
}
const told = (marks: Marks): string =>
  Object.entries(marks)
    .map(([verdict, labels]) => `${verdict} ${labels.length}${reasonsIn(labels)}`)
    .join('; ') || 'no launches';
/** Requests without an answer, or with an error, and how many. */
function watchRequests(page: Page): ReadonlyMap<string, number> {
  const refused = new Map<string, number>();
  const count = (url: string, why: string | number): void => {
    const about = `${why} ${url.replace(/runs\/[^/]+/, 'runs/…').slice(0, 140)}`;
    refused.set(about, (refused.get(about) ?? 0) + 1);
  };
  page.on('response', answer => {
    if (answer.status() >= 400) count(answer.url(), answer.status());
  });
  page.on('requestfailed', request => {
    const why = request.failure()?.errorText ?? '';
    /* the app cancels what is no longer visible */
    if (!why.includes('ERR_ABORTED')) count(request.url(), why);
  });
  return refused;
}
/** The models that the server cannot read at the moment. */
function watchModels(page: Page, say: (what: string) => void): void {
  page.on('response', async answer => {
    if (!new URL(answer.url()).pathname.endsWith('/v1/catalog') || !answer.ok()) return;
    /* the body is gone once the page has closed */
    const { models = [] } = (await answer.json().catch(() => ({}))) as {
      models?: { model: string; available: boolean; error?: string }[];
    };
    const lost = models.filter(({ available }) => !available).map(({ model, error }) => `${model} ${error ?? ''}`);
    if (lost.length) say(`models not available: ${lost.join(', ')}`);
  });
}
/** Whether the hour is before the first one of the newest run. */
const isTooEarly = (status: string): boolean => status.startsWith('Forecast starts');
/** Whether the newest run ends on the selected day, before its hour. */
async function endsOn(page: Page, status: string): Promise<boolean> {
  const day = await page.evaluate(() => {
    const line = document.querySelector('.weekline-days')?.getAttribute('aria-valuetext');
    return line ?? document.querySelector('[data-key-act^="day:"][aria-selected="true"]')?.getAttribute('aria-label');
  });
  return !!day && status.startsWith(`Forecast ends ${day.slice(0, 3)} `);
}
interface Visit {
  readonly address: string;
  readonly name: string;
  readonly today: string;
}
async function look(browser: Browser, { address, name, today }: Visit, screen: keyof typeof SCREENS): Promise<void> {
  const context = await browser.newContext(SCREENS[screen]);
  const page = await context.newPage();
  const say = (what: string, isFault = false): void => {
    const line = `${name}, ${screen}: ${what}`;
    lines.push(line);
    console.log(line);
    if (isFault) faults.push(line);
  };
  const refused = watchRequests(page);
  watchModels(page, say);
  page.on('pageerror', error => say(`error ${error.message}`, true));
  const settle = async (day: number, target = '.mark-pin[data-mark^="pin:"]'): Promise<void> => {
    const look = { target, busy: BUSY };
    try {
      await page.waitForFunction(selectedDay, day, { timeout: TIMEOUT_MS });
      await page.evaluate(
        () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      );
      await page.waitForFunction(ready, look, { timeout: TIMEOUT_MS, polling: 100 });
    } catch (cause) {
      /* A page whose main thread is stuck never answers. */
      const stuck = new Promise<string>(done => setTimeout(() => done('page not answering'), 5_000).unref());
      const seen = Promise.all([page.evaluate(selectedDay, day), page.evaluate(blockers, look)])
        .then(([isDay, busy]) => `day ${isDay ? '' : 'not '}selected, ${busy}`)
        .catch(() => 'page closed');
      const left = await Promise.race([seen, stuck]);
      const answers = [...refused].map(([answer, count]) => `${count} × ${answer}`).join('; ') || 'none';
      throw new Error(
        `${name}, ${screen}: day ${day + 1} still loading ${target} (${left}; failed answers: ${answers})`,
        { cause }
      );
    }
  };
  /** Presses until the app takes one, so the key counts once. */
  const press = async (key: string): Promise<void> => {
    try {
      await page.waitForFunction(pressed, key, { timeout: TIMEOUT_MS, polling: 100 });
    } catch (cause) {
      throw new Error(`${name}, ${screen}: the app does not take ${key}`, { cause });
    }
  };
  await page.goto(address);
  await page.waitForSelector('[data-shell="ready"]', { timeout: TIMEOUT_MS });
  await settle(0);
  if (screen === 'desktop') {
    await page.locator('[data-act="board"]').click();
    await settle(0, '.wide-list .seven button');
    const weeks = await page.locator('.wide-list .seven button:not([aria-label$="Loading"])').count();
    /* in the evening today is over, and the newest run starts later */
    const isOver = isTooEarly(await statusOn(page));
    const blank = (await blanksOn(page, '.wide-list .seven')).filter(label => !isOver || !label.includes(`, ${today}`));
    say(
      `list: ${weeks} days, ${blank.length} without data ${blank.slice(0, 3).join('; ')}`,
      !weeks || !blank.every(label => label.startsWith(NOT_SERVED))
    );
  }
  for (let day = 0; day < DAYS; day++) {
    if (day) {
      await press('PageDown');
      await settle(day);
    }
    const [marks, isOver] = [await marksOn(page), await isMapOver(page)];
    const isEmpty = !Object.keys(marks).length;
    const blank = [...(marks['unknown'] ?? []), ...(marks['point'] ?? [])];
    const status = await statusOn(page);
    /* seven days from its start, the newest run ends partway through the last day */
    const isExcused = isTooEarly(status) || (day === DAYS - 1 && (await endsOn(page, status)));
    const why = blank.length ? ` (${status}: ${blank.slice(0, NAMED).join('; ')})` : '';
    say(
      `day ${day + 1}: ${told(marks)}${isOver ? ', after the last map' : ''}${why}`,
      isEmpty || (!isExcused && !blank.every(label => label.startsWith(NOT_SERVED)))
    );
  }
  for (let day = 1; day < DAYS; day++) await press('PageUp');
  await settle(0);
  const pin = page.locator(LAUNCH).first();
  if (await pin.count()) {
    await pin.evaluate((el: HTMLElement) => el.click());
    await settle(0, '[data-pane-page="launch"], .wide-side .sky');
    const blank = await blanksOn(page, '[data-pane-page="launch"], .wide-side');
    say(`launch: ${blank.join('; ') || 'complete'}`, blank.length > 0);
  } else say('no launch to open', true);
  for (const [answer, count] of refused) say(`${count} × ${answer}`);
  await context.close();
}

const { values: options } = parseArgs({
  options: {
    url: { type: 'string' },
    place: { type: 'string', multiple: true, default: Object.keys(PLACES) },
    shard: { type: 'string', default: '1/1' }
  }
});
for (const name of options.place) if (!Object.hasOwn(PLACES, name)) throw new Error(`Unknown place: ${name}`);
const [part, total] = options.shard.split('/').map(Number);
if (!part || !total || part > total || total > options.place.length || !/^[1-9]\d*\/[1-9]\d*$/.test(options.shard))
  throw new Error(`Invalid place shard: ${options.shard}`);
const places = options.place.filter((_, index) => index % total === part - 1);
const { url, close } = await openSite(options.url);
const browser = await openBrowser(SOFTWARE_3D);
try {
  for (const name of places) {
    const place = PLACES[name]!;
    for (const screen of ['desktop', 'phone'] as const)
      await look(browser, { address: url + linkTo(place), name, today: todayAt(place.lon) }, screen);
  }
} finally {
  await browser.close();
  await close();
}
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    ['## Production forecasts in v2', '', ...lines.map(line => `- ${line}`), ''].join('\n')
  );
if (faults.length) throw new Error(['Without data:', ...faults].join('\n'));
