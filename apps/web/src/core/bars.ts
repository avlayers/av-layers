/** The bars of the time bar: of the open launch, of the open pane, or of the launch that stands for the view. */
import { LOADING, mapReading, ready, valueOf, type Choice, type Reading } from '@av/feed';
import { isInBox, latLon, xNear, type LatLon, type Pos, type Spot } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { assessAt, assessDay, type Assessment } from './assessment.ts';
import { barOf, hillsOf, NO_BAR, soonBars, type Bar, type Bars } from './bar.ts';
import { hoursThere, msOf } from './clock.ts';
import { chosen, feed, isHeld, viewFeed } from './feed.ts';
import { weekOf } from './forecast.ts';
import { siteNow } from './placeat.ts';
import { isWide } from './size.ts';
import { middle, S, type Pane } from './state.ts';
import { hourIndex, noonOf } from './time.ts';
import { isInView, isMapMoving, wholeBox } from './view.ts';

const barsFrom = (assessments: readonly Assessment[], { alt }: Spot): Bars =>
  assessments.map(({ call, facts }) => barOf(call, facts, alt));
export const launchBars = (spot: Spot, day: number, choice: Choice = chosen()): Bars =>
  barsFrom(assessDay(spot, day, choice), spot);
/** The bars of a day by the clock of the launch. The launches of a list can be in different time zones. */
export const localBars = (spot: Spot, day: number, assess = (ms: number): Assessment => assessAt(spot, ms)): Bars =>
  barsFrom(hoursThere(spot, day).map(assess), spot);

let near: Reading<Spot> | null = null;
/** The start of the open route. */
const startOnly = (): Pos | undefined => (S.pane === 'route' ? S.route.points[0] : undefined);
/** On the map, or under a pane of a phone. */
const isStillThere = ({ at }: Spot): boolean => {
  if (isInView(at)) return true;
  if (isWide()) return false;
  const box = wholeBox();
  return isInBox(box, [xNear(at[0], (box[0] + box[2]) / 2), at[1]]);
};
/**
 * The place that stands for the view: the launch nearest to the start of a new route, else the one that the pilot had open last, else the one
 * nearest to the centre of the map. Without launches it is the start or the centre itself. A launch stands for the view as long as it is there,
 * and the one of the pilot again when it is back.
 */
function nearest(): Reading<Spot> {
  const start = startOnly();
  const launches = viewFeed().launches(wholeBox());
  const all = valueOf(launches);
  /** As the feed has it now: a launch can get its ground and its sectors later. One that stands in must be in the list. */
  const current = (spot: Spot | null, isOwn: boolean): Spot | null => {
    const now = spot && (all?.find(({ id }) => id === spot.id) ?? (isOwn || !all ? spot : null));
    return now && isStillThere(now) ? now : null;
  };
  const kept = start ? null : (current(S.lastSite, true) ?? current(S.standIn, false));
  if (kept) {
    if (!near || valueOf(near) !== kept) near = ready(kept);
    return near;
  }
  /* while the map moves every place on the way would load */
  if (near && isMapMoving()) return near;
  const [x, y] = start ?? [S.map.x, S.map.y];
  const launch = minBy(all ?? [], ({ at }) => Math.hypot(xNear(at[0], x) - x, at[1] - y));
  const centre = (): Reading<Spot> => (launches.state === 'loading' ? launches : feed().spot(latLon([x, y])));
  near = launch ? ready(launch) : centre();
  S.standIn = launch ?? null;
  return near;
}
/** The bars of a launch, or why they are missing. */
export const readBars = (spot: Spot, day: number, choice: Choice = chosen()): Reading<Bars> =>
  mapReading(weekOf(spot, choice, msOf(noonOf(day))), () => launchBars(spot, day, choice));
/** The bars of the place that stands for the view. */
export function viewBars(day: number, choice: Choice = chosen()): Reading<Bars> {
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
/** The place whose bars stand for the view; null while the bars are those of a pane. */
export const representative = (): Spot | null => (paneProvider() ? null : valueOf(nearest()));
const viewName = (): string => representative()?.name ?? '';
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
