/**
 * `pnpm live:web [--url <site>] [--place <name>]…`: opens v2 with the forecasts of the API that the site was built for, and lists what has no
 * data: launches on the map on seven days, the weeks of the list, and the pages of a launch. Fails for a launch without a verdict, for a
 * week without data, and for a page without data. One place for each model.
 */
import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { REASONS } from '@av/pilot';
import type { Browser, Page } from 'playwright';
import { LAUNCH, openBrowser, openSite } from './built-site.js';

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
const HOUR_MS = 3_600_000;
/** The best hour for flying, in the time of the sun. */
const HOUR = 13;
/** Hours the sun of a place is ahead of UTC. */
const aheadAt = ({ lon }: Place): number => Math.round(lon / 15);
/** The link to a place at this hour today. */
function linkTo(place: Place): string {
  const { lat, lon, z } = place;
  const ahead = aheadAt(place);
  const today = Math.floor((Date.now() / HOUR_MS + ahead) / 24) * 24;
  const t = new Date((today + HOUR - ahead) * HOUR_MS).toISOString().replace('.000Z', 'Z');
  return `/v2/?lat=${lat}&lon=${lon}&z=${z}&t=${t}`;
}
/** `Saturday` */
const todayAt = (place: Place): string =>
  new Date(Date.now() + aheadAt(place) * HOUR_MS).toLocaleDateString('en', { weekday: 'long', timeZone: 'UTC' });
const SCREENS = {
  desktop: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
};
/** GFS leaves out Russia, 5 km from this launch, and the finer models end after three days. */
const NOT_SERVED = 'Kazbegi, ';
/** Greatest number of launches in a line. */
const NAMED = 4;
const DAYS = 7;
const TIMEOUT_MS = 90_000;
/** Without a change for this time the page has loaded, ms. */
const REST_MS = 2000;
const NO_DATA = 'No data';

/** Waits until nothing loads. Returns false after `TIMEOUT_MS`. */
async function settle(page: Page): Promise<boolean> {
  /* rows of a list load once they are on the screen */
  const isLoading = () =>
    [...document.querySelectorAll('.mark[data-verdict=wait], [aria-label*="Loading"]')].some(
      el => el.getBoundingClientRect().top < innerHeight
    );
  const end = Date.now() + TIMEOUT_MS;
  let rested = 0;
  while (Date.now() < end && rested < REST_MS) {
    await page.waitForTimeout(250);
    rested = (await page.evaluate(isLoading)) ? 0 : rested + 250;
  }
  return rested >= REST_MS;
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
    const { models = [] } = (await answer.json()) as {
      models?: { model: string; available: boolean; error?: string }[];
    };
    const lost = models.filter(({ available }) => !available).map(({ model, error }) => `${model} ${error ?? ''}`);
    if (lost.length) say(`models not available: ${lost.join(', ')}`);
  });
}
/** Whether the hour is before the first one of the newest run. */
const isTooEarly = (status: string): boolean => status.startsWith('Forecast starts');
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
  await page.goto(address);
  await page.waitForSelector('[data-shell="ready"]', { timeout: TIMEOUT_MS });
  if (!(await settle(page))) say('still loading', true);
  if (screen === 'desktop') {
    await page.locator('[data-act="board"]').click();
    await settle(page);
    const weeks = page.locator('.wide-list .seven button:not([aria-label$="Loading"])');
    /* in the evening today is over, and the newest run starts later */
    const isOver = isTooEarly(await statusOn(page));
    const blank = (await blanksOn(page, '.wide-list .seven')).filter(label => !isOver || !label.includes(`, ${today}`));
    say(
      `list: ${await weeks.count()} days, ${blank.length} without data ${blank.slice(0, 3).join('; ')}`,
      !blank.every(label => label.startsWith(NOT_SERVED))
    );
  }
  for (let day = 0; day < DAYS; day++) {
    if (day) await page.keyboard.press('PageDown');
    await settle(page);
    const [marks, isOver] = [await marksOn(page), await isMapOver(page)];
    const blank = [...(marks['unknown'] ?? []), ...(marks['point'] ?? [])];
    const status = await statusOn(page);
    const why = blank.length ? ` (${status}: ${blank.slice(0, NAMED).join('; ')})` : '';
    say(
      `day ${day + 1}: ${told(marks)}${isOver ? ', after the last map' : ''}${why}`,
      !isTooEarly(status) && !blank.every(label => isOver && label.startsWith(NOT_SERVED))
    );
  }
  for (let day = 1; day < DAYS; day++) await page.keyboard.press('PageUp');
  await settle(page);
  const pin = page.locator(LAUNCH).first();
  if (await pin.count()) {
    await pin.evaluate((el: HTMLElement) => el.click());
    await settle(page);
    const blank = await blanksOn(page, '[data-pane-page="launch"], .wide-side');
    say(`launch: ${blank.join('; ') || 'complete'}`, blank.length > 0);
  }
  for (const [answer, count] of refused) say(`${count} × ${answer}`);
  await context.close();
}

const { values: options } = parseArgs({
  options: { url: { type: 'string' }, place: { type: 'string', multiple: true, default: Object.keys(PLACES) } }
});
const { url, close } = await openSite(options.url);
const browser = await openBrowser();
try {
  for (const [name, place] of Object.entries(PLACES))
    if (options.place.includes(name))
      for (const screen of ['desktop', 'phone'] as const)
        await look(browser, { address: url + linkTo(place), name, today: todayAt(place) }, screen);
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
