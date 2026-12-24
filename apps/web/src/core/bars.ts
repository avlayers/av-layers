/** The hours of whatever is open, as bars: one launch, a glide, a route, an airspace, or every launch on the map. */
import { LOADING, valueOf, type Choice, type Reading } from '@av/feed';
import { clamp } from '@av/sky/math';
import {
  call,
  facts,
  longest,
  REASONS,
  type Call,
  type Facts,
  type LatLon,
  type Reason,
  type Spot,
  type Verdict
} from '@av/pilot';
import type { Bar, Bars } from '../paint/hills.ts';
import { NO_BAR, NO_BARS, SOON_BAR, SOON_BARS } from '../paint/hills.ts';
import { chosen, clockNow, dayLooks, feed, middle, viewBox, weekOf, type Look } from './world.ts';
import { isWide } from '../shell/size.ts';
import { DAYS, HOURS } from './time.ts';
import { S, type Pane } from './state.ts';

/** From this day on only the global model reaches. */
export const OUTLOOK = 3;

export const heightOf = (verdict: Verdict, known: Pick<Facts, 'climb' | 'top'> | null, alt: number): number =>
  verdict === 'no' || verdict === 'unknown'
    ? 0
    : known && known.climb !== null && known.top !== null && known.climb >= 0.35
      ? 0.3 + 0.7 * clamp((known.top - alt) / 1900) ** 0.68
      : 0.3;
export const skyOf = (known: Facts | null): Bar['sky'] =>
  !known ? 0 : (known.storm ?? 0) >= 2 ? 3 : (known.rain ?? 0) > 0.3 ? 2 : known.deck && known.deck.cover > 0.5 ? 1 : 0;

const barOf = ({ call: { verdict, soft, reason, waiting }, facts: known }: Look, alt: number): Bar =>
  waiting
    ? SOON_BAR
    : verdict === 'unknown'
      ? NO_BAR
      : {
          verdict,
          soft,
          height: heightOf(verdict, known, alt),
          sky: skyOf(known),
          sign: reason && verdict !== 'ok' ? REASONS[reason].icon : null,
          name: reason ? REASONS[reason].name : ''
        };
export const launchBars = (spot: Spot, day: number, choice: Choice = chosen()): Bars =>
  dayLooks(spot, day, choice).map(look => barOf(look, spot.alt));

/* ---- all launches in view as one bar: how many are on, how good they are, and what stops the rest ---- */
function together(looks: readonly { readonly bar: Bar; readonly reason: Reason | null }[]): Bar {
  const known = looks.filter(({ bar }) => bar.verdict !== 'unknown');
  const n = known.length;
  if (!n) return NO_BAR;
  const count = (test: (bar: Bar) => boolean) => known.filter(({ bar }) => test(bar)).length;
  const sum = (verdict: Verdict) => known.reduce((s, { bar }) => (bar.verdict === verdict ? s + bar.height : s), 0);
  const on = count(bar => bar.verdict === 'ok');
  const maybe = count(bar => bar.verdict === 'care');
  const verdict: Verdict = on && (on / n >= 0.15 || !maybe) ? 'ok' : on + maybe ? 'care' : 'no';
  const reasons = new Map<Reason, number>();
  for (const { bar, reason } of known)
    if (bar.verdict !== 'ok' && reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  const main = verdict === 'ok' ? null : ([...reasons].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null);
  const storm = count(bar => bar.sky === 3) / n;
  const wet = count(bar => bar.sky >= 2) / n;
  const cloudy = count(bar => bar.sky === 1) / n;
  return {
    verdict,
    soft: known.every(({ bar }) => bar.soft),
    height: verdict === 'no' ? 0 : clamp((sum('ok') + 0.5 * sum('care')) / n, 0.16, 1),
    sky: storm > 0.3 ? 3 : wet > 0.4 ? 2 : cloudy > 0.5 ? 1 : 0,
    sign: main ? REASONS[main].icon : null,
    name: main ? REASONS[main].name : ''
  };
}
let shared: { readonly of: unknown; readonly limits: unknown; readonly days: Map<number, Bars> } | null = null;
export function regionBars(day: number, choice: Choice = chosen()): Reading<Bars> {
  const answer = feed().launchWeeks(viewBox(), choice);
  if (answer.state !== 'ready') return answer;
  if (shared?.of !== answer.value || shared.limits !== S.limits)
    shared = { of: answer.value, limits: S.limits, days: new Map() };
  let bars = shared.days.get(day);
  if (!bars) {
    bars = HOURS.map(hour =>
      together(
        answer.value.map(({ spot, week }) => {
          const air = week.at(day * 24 + hour) ?? null;
          const known = air && facts(air, spot);
          const said: Call | null = known && call(known, spot, S.limits);
          return { bar: said ? barOf({ call: said, facts: known }, spot.alt) : NO_BAR, reason: said?.reason ?? null };
        })
      )
    );
    shared.days.set(day, bars);
  }
  return { state: 'ready', value: bars };
}

/** One launch for all of them: on a big screen the one beside the map, else the nearest to its middle. */
function centre(): Spot | null {
  if (isWide()) return S.site;
  let best: Spot | null = null;
  let least = Infinity;
  for (const spot of valueOf(feed().launches(viewBox())) ?? []) {
    const away = Math.hypot(spot.at[0] - S.map.x, spot.at[1] - S.map.y);
    if (away < least) {
      least = away;
      best = spot;
    }
  }
  return best;
}
/** The hours over the bare map. Where no server knows them for all launches, one speaks for the rest. */
export function mapBars(day: number, choice: Choice = chosen()): Reading<Bars> {
  const all = regionBars(day, choice);
  if (all.state !== 'blank') return all;
  const one = centre();
  const week = one && weekOf(one, choice);
  if (!week) return feed().launches(viewBox()).state === 'loading' ? LOADING : all;
  return week.state === 'ready' ? { state: 'ready', value: launchBars(one, day, choice) } : week;
}

type Days = (day: number) => Reading<Bars>;
const owners = new Map<Pane, { readonly days: Days; readonly has: () => boolean }>();
/** Panes with hours of their own say so here, and when they have them; until then, and in any other pane, the bar shows the launches in view. */
export const ownHours = (pane: Pane, days: Days, has: () => boolean = () => true): void => {
  owners.set(pane, { days, has });
};
const siteDays: Days = day => (S.site ? { state: 'ready', value: launchBars(S.site, day) } : LOADING);
ownHours('launch', siteDays);
const own = (): Days | null => {
  const pane = S.pane && owners.get(S.pane);
  return pane && pane.has() ? pane.days : null;
};
export type Hours = 'main' | 'launch';
export const hoursOf = (what: Hours, day: number): Reading<Bars> =>
  (what === 'launch' ? siteDays : (own() ?? mapBars))(day);
/** The launch that speaks on the bar right now, so the map can say its name. */
export const speaker = (): Spot | null =>
  own() || feed().launchWeeks(viewBox(), chosen()).state !== 'blank' ? null : centre();
/** Where the forecast on the screen is asked for: the open place, the launch that speaks, or the middle of the map. One place, so one request; null while the launches are on their way. */
export const forecastAt = (): LatLon | null =>
  speaker() ?? (S.pane !== 'launch' && feed().launches(viewBox()).state === 'loading' ? null : middle());

/* ---- did a day turn since the forecast before? Worked out in quiet moments, a day at a time ---- */
/** Hours to fly gained or lost that are worth a mark. */
const WORTH = 3;
const turns = new Map<string, number>();
const jobs: { readonly key: string; readonly spot: Spot; readonly day: number }[] = [];
const flyable = (bars: Bars): number =>
  bars.reduce((n, bar) => n + (bar.verdict === 'ok' ? 1 : bar.verdict === 'care' ? 0.5 : 0), 0);
let redraw: () => void = () => {};
export const onTurned = (listener: () => void): void => {
  redraw = listener;
};
function work(): void {
  const job = jobs.shift();
  if (!job) return;
  const before = launchBars(job.spot, job.day, { ...chosen(), before: 1 });
  if (before.some(bar => bar.verdict !== 'unknown')) {
    const change = flyable(launchBars(job.spot, job.day)) - flyable(before);
    if (turns.size > 200) turns.clear();
    turns.set(job.key, Math.abs(change) < WORTH ? 0 : Math.sign(change));
    redraw();
  }
  if (jobs.length) setTimeout(work, 14);
}
/** 1 better than in the forecast before, −1 worse, 0 the same or not known. Only for one launch: for a whole view no server has it. */
export function turned(what: Hours, day: number): number {
  const spot = S.site;
  if (!spot || (what === 'main' && S.pane !== 'launch') || day < 0 || day >= DAYS) return 0;
  const { wind, gust, land, climb, gap } = S.limits;
  const key = [spot.id, day, S.model, wind, gust, land, climb, gap, clockNow().date(0)].join();
  const known = turns.get(key);
  if (known !== undefined) return known;
  if (!jobs.some(job => job.key === key)) {
    jobs.push({ key, spot, day });
    if (jobs.length === 1) setTimeout(work, S.still ? 0 : 420);
  }
  return 0;
}

export const fromTo = ([from, to]: readonly [number, number]): string =>
  from === to ? `at ${from}` : `${from} to ${to}`;
/** "in limits 10 to 13": the words behind a day, for a long press and for screen readers. */
export function sayDay(bars: Bars): string {
  const hours = bars.map((bar, i) => [HOURS[i]!, bar] as const);
  const ok = longest(hours, 'ok');
  const care = longest(hours, 'care');
  return ok
    ? `in limits ${fromTo(ok)}`
    : care
      ? `care, ${fromTo(care)}`
      : bars.some(bar => bar.verdict === 'no')
        ? 'no'
        : 'not known';
}
export const bestOf = (bars: Bars): readonly [number, number, Bar] | null => {
  const hours = bars.map((bar, i) => [HOURS[i]!, bar] as const);
  const span = longest(hours, 'ok') ?? longest(hours, 'care');
  return span && [span[0], span[1], bars[span[0] - HOURS[0]!]!];
};
/** Hours that are on their way are empty places; hours nobody has are dots. */
export const barsOf = (reading: Reading<Bars>): Bars =>
  reading.state === 'ready' ? reading.value : reading.state === 'loading' ? SOON_BARS : NO_BARS;
