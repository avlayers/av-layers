/** The hours of whatever is open: one launch, a glide, a route, an airspace, or every launch on the map. */
import { LOADING, mapReading, ready, valueOf, type Choice, type Reading } from '@av/feed';
import { REASONS, type LatLon, type Reason, type Spot, type Verdict } from '@av/pilot';
import { clamp, leastBy } from '@av/sky/math';
import { barOf, NO_BAR, type Bar, type Bars } from './bar.ts';
import { isWide } from './size.ts';
import { S, type Pane } from './state.ts';
import { HOURS } from './time.ts';
import {
  chosen,
  dayLooks,
  feed,
  feedVersion,
  hoursThere,
  isMapMoving,
  judge,
  limitsKey,
  lookAt,
  middle,
  msOf,
  viewBox,
  weekOf,
  type Look
} from './world.ts';

const barsFrom = (looks: readonly Look[], { alt }: Spot): Bars =>
  looks.map(({ call, facts }) => barOf(call, facts, alt));
export const launchBars = (spot: Spot, day: number, choice: Choice = chosen()): Bars =>
  barsFrom(dayLooks(spot, day, choice), spot);
/** The same day by the clock of the launch, for a list that may hold launches from anywhere. */
export const ownBars = (spot: Spot, day: number): Bars =>
  barsFrom(
    hoursThere(spot, day).map(ms => lookAt(spot, ms)),
    spot
  );

/* ---- all launches in view as one bar: how many are on, how good they are, and what stops the rest ---- */
interface Judged {
  readonly bar: Bar;
  readonly reason: Reason | null;
}
/** Shares of the launches from which the whole region counts as on, and from which it has storms, rain or cloud. */
const ENOUGH = 0.15;
const STORMY = 0.3;
const WET = 0.4;
const CLOUDY = 0.5;
function regionVerdict(on: number, maybe: number): Verdict {
  if (on >= ENOUGH) return 'ok';
  return on + maybe > 0 ? 'care' : 'no';
}
function regionSky(share: (test: (bar: Bar) => boolean) => number): Bar['sky'] {
  if (share(bar => bar.sky === 3) > STORMY) return 3;
  if (share(bar => bar.sky >= 2) > WET) return 2;
  return share(bar => bar.sky === 1) > CLOUDY ? 1 : 0;
}
/** What stops most of the launches that are not on. */
function mainReason(judged: readonly Judged[]): Reason | null {
  const counts = new Map<Reason, number>();
  for (const { bar, reason } of judged)
    if (bar.verdict !== 'ok' && reason) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const most = Math.max(0, ...counts.values());
  return [...counts].find(([, count]) => count === most)?.[0] ?? null;
}
function together(all: readonly Judged[]): Bar {
  const judged = all.filter(({ bar }) => bar.verdict !== 'unknown');
  if (!judged.length) return NO_BAR;
  const share = (test: (bar: Bar) => boolean) => judged.filter(({ bar }) => test(bar)).length / judged.length;
  const lift = (of: Verdict) =>
    judged.reduce((sum, { bar }) => sum + (bar.verdict === of ? bar.height : 0), 0) / judged.length;
  const verdict = regionVerdict(
    share(bar => bar.verdict === 'ok'),
    share(bar => bar.verdict === 'care')
  );
  const reason = verdict === 'ok' ? null : mainReason(judged);
  return {
    verdict,
    soft: judged.every(({ bar }) => bar.soft),
    height: verdict === 'no' ? 0 : clamp(lift('ok') + 0.5 * lift('care'), 0.16, 1),
    sky: regionSky(share),
    sign: reason ? REASONS[reason].icon : null,
    name: reason ? REASONS[reason].name : ''
  };
}
/** The last answer for the region with the days that were made of it. */
let shared: { readonly of: unknown; readonly key: string; readonly days: Map<number, Bars> } | null = null;
export function regionBars(day: number, choice: Choice = chosen()): Reading<Bars> {
  return mapReading(feed().launchWeeks(viewBox(), choice), weeks => {
    const key = `${limitsKey()}|${feedVersion()}`;
    if (shared?.of !== weeks || shared.key !== key) shared = { of: weeks, key, days: new Map() };
    const held = shared.days.get(day);
    if (held) return held;
    const judgeAt = ({ spot, week }: (typeof weeks)[number], hour: number): Judged => {
      const { call, facts } = judge(spot, week.at(msOf(day * 24 + hour)));
      return { bar: barOf(call, facts, spot.alt), reason: call.reason };
    };
    const bars = HOURS.map(hour => together(weeks.map(one => judgeAt(one, hour))));
    shared.days.set(day, bars);
    return bars;
  });
}

/** The launch nearest to the middle of the map when it last came to rest: the week of every one it passes would load otherwise. */
let near: { readonly of: unknown; readonly x: number; readonly y: number; readonly spot: Spot | null } | null = null;
function nearest(): Spot | null {
  const { x, y } = S.map;
  if (near?.spot && isMapMoving()) return near.spot;
  const launches = valueOf(feed().launches(viewBox())) ?? [];
  if (near?.of !== launches || near.x !== x || near.y !== y) {
    const spot = leastBy(launches, ({ at }) => Math.hypot(at[0] - x, at[1] - y));
    near = { of: launches, x, y, spot };
  }
  return near.spot;
}
/** One launch for all of them: on a big screen the one beside the map, else the nearest to its middle. */
const centre = (): Spot | null => (isWide() ? S.site : nearest());
/** The hours over the bare map. Where no server knows them for all launches, one speaks for the rest. */
export function mapBars(day: number, choice: Choice = chosen()): Reading<Bars> {
  const all = regionBars(day, choice);
  if (all.state !== 'blank') return all;
  const one = centre();
  if (one) return mapReading(weekOf(one, choice), () => launchBars(one, day, choice));
  return feed().launches(viewBox()).state === 'loading' ? LOADING : all;
}

type Days = (day: number) => Reading<Bars>;
const owners = new Map<Pane, { readonly days: Days; readonly has: () => boolean }>();
/** Panes with hours of their own say so here, and when they have them; until then, and in any other pane, the bar shows the launches in view. */
export const ownHours = (pane: Pane, days: Days, has: () => boolean = () => true): void => {
  owners.set(pane, { days, has });
};
const siteDays: Days = day => (S.site ? ready(launchBars(S.site, day)) : LOADING);
ownHours('launch', siteDays);
const paneDays = (): Days | null => {
  const owner = S.pane && owners.get(S.pane);
  return owner && owner.has() ? owner.days : null;
};
/** The bar follows the open pane, or stays with the open launch. */
export const BAR_IDS = ['main', 'launch'] as const;
export type BarId = (typeof BAR_IDS)[number];
export const hoursOf = (what: BarId, day: number): Reading<Bars> =>
  (what === 'launch' ? siteDays : (paneDays() ?? mapBars))(day);
/** The launch that speaks on the bar right now, so the map can say its name. */
export const speaker = (): Spot | null =>
  paneDays() || feed().launchWeeks(viewBox(), chosen()).state !== 'blank' ? null : centre();
/** Where the forecast on the screen is asked for: the open place, the launch that speaks, or the middle of the map. One place, so one request; null while the launches are on their way. */
export function forecastAt(): LatLon | null {
  const one = speaker();
  if (one) return one;
  return S.pane !== 'launch' && feed().launches(viewBox()).state === 'loading' ? null : middle();
}
