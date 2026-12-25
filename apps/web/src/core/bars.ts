/** The bars of the time bar: of the open launch, of the open pane, or of the launches in view. */
import { LOADING, mapReading, ready, valueOf, type Choice, type Reading } from '@av/feed';
import type { LatLon, Spot } from '@av/pilot';
import { leastBy } from '@av/sky/math';
import { assessAt, assessDay, type Assessment } from './assessment.ts';
import { barOf, type Bars } from './bar.ts';
import { hoursThere } from './clock.ts';
import { chosen, feed } from './feed.ts';
import { weekOf } from './forecast.ts';
import { regionBars } from './region.ts';
import { isWide } from './size.ts';
import { middle, S, type Pane } from './state.ts';
import { isMapMoving, viewBox } from './view.ts';

const barsFrom = (assessments: readonly Assessment[], { alt }: Spot): Bars =>
  assessments.map(({ call, facts }) => barOf(call, facts, alt));
export const launchBars = (spot: Spot, day: number, choice: Choice = chosen()): Bars =>
  barsFrom(assessDay(spot, day, choice), spot);
/** The bars of a day by the clock of the launch. The launches of a list can be in different time zones. */
export const localBars = (spot: Spot, day: number): Bars =>
  barsFrom(
    hoursThere(spot, day).map(ms => assessAt(spot, ms)),
    spot
  );

/** The launch nearest to the centre of the map. It is kept while the map moves, or every launch on the way would load. */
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
/** The launch that stands for the view: in the wide layout the open one, else the nearest to the centre of the map. */
const mainLaunch = (): Spot | null => (isWide() ? S.site : nearest());
/** The bars of all launches in view, or of the main one if the feed cannot serve all. */
export function viewBars(day: number, choice: Choice = chosen()): Reading<Bars> {
  const all = regionBars(day, choice);
  if (all.state !== 'blank') return all;
  const launch = mainLaunch();
  if (launch) return mapReading(weekOf(launch, choice), () => launchBars(launch, day, choice));
  return feed().launches(viewBox()).state === 'loading' ? LOADING : all;
}

type DayBars = (day: number) => Reading<Bars>;
interface Provider {
  readonly bars: DayBars;
  readonly has: () => boolean;
}
const providers = new Map<Pane, Provider>();
/** Sets the bars for a pane. While `has` is false, and in all other panes, the bars are those of the view. */
export const provideBars = (pane: Pane, bars: DayBars, has: () => boolean = () => true): void => {
  providers.set(pane, { bars, has });
};
const siteBars: DayBars = day => (S.site ? ready(launchBars(S.site, day)) : LOADING);
provideBars('launch', siteBars);
function paneBars(): DayBars | null {
  const provider = S.pane && providers.get(S.pane);
  return provider?.has() ? provider.bars : null;
}
/** `main` follows the open pane, `launch` always has the open launch. */
export const BAR_IDS = ['main', 'launch'] as const;
export type BarId = (typeof BAR_IDS)[number];
export const dayBars = (id: BarId, day: number): Reading<Bars> =>
  (id === 'launch' ? siteBars : (paneBars() ?? viewBars))(day);
/** The launch whose bars stand for the view; null if the bars are those of all launches or of a pane. */
export const representative = (): Spot | null =>
  paneBars() || feed().launchWeeks(viewBox(), chosen()).state !== 'blank' ? null : mainLaunch();
/** The place whose forecast is on the screen; null while the launches are loading. */
export function forecastPlace(): LatLon | null {
  const launch = representative();
  if (launch) return launch;
  return S.pane !== 'launch' && feed().launches(viewBox()).state === 'loading' ? null : middle();
}
