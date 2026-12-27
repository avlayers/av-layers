/** The bars of the time bar: of the open launch, of the open pane, or of the launches in view. */
import { LOADING, mapReading, ready, valueOf, type Choice, type Reading } from '@av/feed';
import { latLon, type LatLon, type Pos, type Spot } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { assessAt, assessDay, type Assessment } from './assessment.ts';
import { barOf, barText, hillsOf, NO_BAR, soonBars, type Bar, type Bars } from './bar.ts';
import { dayLabel, hoursThere, msOf } from './clock.ts';
import { chosen, feed, isHeld, viewFeed } from './feed.ts';
import { weekOf } from './forecast.ts';
import { format } from './format.ts';
import { siteNow } from './placeat.ts';
import { regionBars } from './region.ts';
import { middle, S, type Pane } from './state.ts';
import { dayOf, hourIndex, noonOf } from './time.ts';
import { isInView, isMapMoving, wholeBox } from './view.ts';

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

let near: Reading<Spot> | null = null;
/** The start of a route that has no goal yet. */
const startOnly = (): Pos | undefined => (S.pane === 'route' ? S.route.points[0] : undefined);
/**
 * The place that stands for the view: the launch nearest to the start of a new route, else the one that was open last, else the one nearest to
 * the centre of the map. Without launches it is the start or the centre itself. It stays the same while the map moves, or every place on the way
 * would load.
 */
function nearest(): Reading<Spot> {
  const { lastSite } = S;
  const start = startOnly();
  if (!start && lastSite && isInView(lastSite.at)) {
    if (!near || valueOf(near) !== lastSite) near = ready(lastSite);
    return near;
  }
  if (near && isMapMoving()) return near;
  const [x, y] = start ?? [S.map.x, S.map.y];
  const launches = viewFeed().launches(wholeBox());
  const launch = minBy(valueOf(launches) ?? [], ({ at }) => Math.hypot(at[0] - x, at[1] - y));
  const centre = (): Reading<Spot> => (launches.state === 'loading' ? launches : feed().spot(latLon([x, y])));
  near = launch ? ready(launch) : centre();
  return near;
}
/** The bars of a launch, or why they are missing. */
export const readBars = (spot: Spot, day: number, choice: Choice = chosen()): Reading<Bars> =>
  mapReading(weekOf(spot, choice, msOf(noonOf(day))), () => launchBars(spot, day, choice));
/** The bars of all launches in view, or of one place if the feed cannot serve all. */
export function viewBars(day: number, choice: Choice = chosen()): Reading<Bars> {
  const all = regionBars(day, choice);
  if (all.state !== 'blank') return all;
  if (isHeld('bars')) return LOADING;
  const place = nearest();
  return place.state === 'ready' ? readBars(place.value, day, choice) : place;
}

type DayBars = (day: number) => Reading<Bars>;
interface Provider {
  readonly bars: DayBars;
  /** What they are the hours of: a place, or the start of a route. */
  readonly name: () => string;
  /** The place whose forecast is on the screen. */
  readonly place: () => LatLon | null;
  /** The bar of the current time, for a pane whose time can be between two hours. */
  readonly now?: () => Bar;
  /** The time at the selected place of a flight; null without one. */
  readonly passing?: () => number | null;
  /** While it is false the bars are those of the view. */
  readonly has?: () => boolean;
}
const providers = new Map<Pane, Provider>();
/** Sets the bars for a pane. All other panes have those of the view. */
export const provideBars = (pane: Pane, provider: Provider): void => {
  providers.set(pane, provider);
};
function siteBars(day: number, choice: Choice = chosen()): Reading<Bars> {
  const site = siteNow();
  return site.state === 'ready' ? readBars(site.value, day, choice) : site;
}
const siteName = (): string => S.site?.name ?? '';
provideBars('launch', { bars: siteBars, name: siteName, place: middle });
function paneProvider(): Provider | null {
  const pane = S.pane;
  const provider = pane && providers.get(pane);
  return provider && (provider.has?.() ?? true) ? provider : null;
}
/** The bars of a day for what is open. */
export function dayBars(day: number): Reading<Bars> {
  const reading = (paneProvider()?.bars ?? viewBars)(day);
  const bars = valueOf(reading);
  if (bars && !bars[0]?.soon) last.set(day, bars);
  return reading;
}
/** The last known bars of each day. */
const last = new Map<number, Bars>();
/** The hills that were shown before. They stay while the data of a flight load, and while it is calculated. */
export function hillsBefore(day: number): Bars {
  const bars = last.get(day);
  return bars ? hillsOf(bars) : soonBars();
}
/** Whether the feed has the hours of all launches in view. */
export const hasRegion = (): boolean => viewFeed().launchWeeks(wholeBox(), chosen()).state !== 'blank';
/** The place whose bars stand for the view; null if the bars are those of all launches or of a pane. */
export function representative(): Spot | null {
  return paneProvider() || hasRegion() ? null : valueOf(nearest());
}
const viewName = (): string => representative()?.name ?? 'In view';
const isLaunchOpen = (): boolean => S.pane === 'launch';
/** The place that the screen is about: the open one, or the one that stands for the view, also during a flight. */
export const placeNow = (): Reading<Spot> => (isLaunchOpen() ? siteNow() : nearest());
/** Its bars from one model. */
export const modelBars = (day: number, choice: Choice): Reading<Bars> =>
  isLaunchOpen() ? siteBars(day, choice) : viewBars(day, choice);
/** What the bars are the hours of. */
export const barsName = (): string => (paneProvider()?.name ?? viewName)();
/** The place whose forecast is on the screen; null while the launches are loading, and while the hours of the view are held back. */
export function forecastPlace(): LatLon | null {
  const provider = paneProvider();
  if (provider) return provider.place();
  if (isHeld('bars')) return null;
  return representative() ?? (viewFeed().launches(wholeBox()).state === 'loading' ? null : middle());
}

/** The time at the selected place of the open flight, for a second marker. */
export const passingT = (): number | null => paneProvider()?.passing?.() ?? null;
/** The bar of the open time. `bars` are those of its day. */
export const openBar = (bars: Bars): Bar => paneProvider()?.now?.() ?? bars[hourIndex(S.t)] ?? NO_BAR;
/** The open hour in words, for the sliders of the time. */
export function openHourText(bar: Bar): string {
  const { long, number } = dayLabel(dayOf(S.t));
  return `${long} ${number}, ${format().clock(S.t)}, ${barText(bar)}`;
}
