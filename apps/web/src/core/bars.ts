/** The bars of the time bar: of the open launch, of the open pane, or of the launches in view. The wide layout always has an open launch. */
import { blank, LOADING, mapReading, valueOf, type Choice, type Reading } from '@av/feed';
import type { LatLon, Spot } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { assessAt, assessDay, type Assessment } from './assessment.ts';
import { barOf, barText, NO_BAR, type Bar, type Bars } from './bar.ts';
import { dayLabel, hoursThere } from './clock.ts';
import { chosen, viewFeed } from './feed.ts';
import { weekOf } from './forecast.ts';
import { format } from './format.ts';
import { siteNow } from './placeat.ts';
import { regionBars } from './region.ts';
import { isWide } from './size.ts';
import { middle, S, type Pane } from './state.ts';
import { dayOf, hourIndex } from './time.ts';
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

let near: Spot | null = null;
/** The launch nearest to the centre of the map. It stays the same while the map moves, or every launch on the way would load. */
function nearest(): Spot | null {
  const { x, y } = S.map;
  if (!near || !isMapMoving())
    near = minBy(valueOf(viewFeed().launches(viewBox())) ?? [], ({ at }) => Math.hypot(at[0] - x, at[1] - y));
  return near;
}
/** The bars of a launch, or why they are missing. */
export const readBars = (spot: Spot, day: number, choice: Choice = chosen()): Reading<Bars> =>
  mapReading(weekOf(spot, choice), () => launchBars(spot, day, choice));
/** The bars of the open launch in the wide layout. On a phone those of all launches in view, or of one of them if the feed cannot serve all. */
export function viewBars(day: number, choice: Choice = chosen()): Reading<Bars> {
  const all = isWide() ? null : regionBars(day, choice);
  if (all && all.state !== 'blank') return all;
  const launch = isWide() ? S.site : nearest();
  if (launch) return readBars(launch, day, choice);
  return viewFeed().launches(viewBox()).state === 'loading' ? LOADING : (all ?? blank('outside'));
}

type DayBars = (day: number) => Reading<Bars>;
interface Provider {
  readonly bars: DayBars;
  /** The bar of the current time, for a pane whose time can be between two hours. */
  readonly now?: () => Bar;
  /** While it is false the bars are those of the view. */
  readonly has?: () => boolean;
}
const providers = new Map<Pane, Provider>();
/** Sets the bars for a pane. All other panes have those of the view. */
export const provideBars = (pane: Pane, provider: Provider): void => {
  providers.set(pane, provider);
};
const siteBars: DayBars = day => {
  const site = siteNow();
  return site.state === 'ready' ? readBars(site.value, day) : site;
};
provideBars('launch', { bars: siteBars });
function paneProvider(): Provider | null {
  const provider = S.pane && providers.get(S.pane);
  return provider && (provider.has?.() ?? true) ? provider : null;
}
/** `main` follows the open pane, `launch` always has the open launch. */
export const BAR_IDS = ['main', 'launch'] as const;
export type BarId = (typeof BAR_IDS)[number];
export const dayBars = (id: BarId, day: number): Reading<Bars> =>
  (id === 'launch' ? siteBars : (paneProvider()?.bars ?? viewBars))(day);
/** Whether the feed has the hours of all launches in view. */
export const hasRegion = (): boolean => viewFeed().launchWeeks(viewBox(), chosen()).state !== 'blank';
/** The launch whose bars stand for the view; null if the bars are those of all launches or of a pane. */
export function representative(): Spot | null {
  if (paneProvider()) return null;
  if (isWide()) return S.site;
  return hasRegion() ? null : nearest();
}
/** The place whose forecast is on the screen; null while the launches are loading. */
export function forecastPlace(): LatLon | null {
  const launch = representative();
  if (launch) return launch;
  return S.pane !== 'launch' && viewFeed().launches(viewBox()).state === 'loading' ? null : middle();
}

/** The bar of the open time. `bars` are those of its day. */
export const openBar = (id: BarId, bars: Bars): Bar =>
  (id === 'main' ? paneProvider()?.now?.() : null) ?? bars[hourIndex(S.t)] ?? NO_BAR;
/** The open hour in words, for the sliders of the time. */
export function openHourText(bar: Bar): string {
  const { long, number } = dayLabel(dayOf(S.t));
  return `${long} ${number}, ${format().clock(S.t)}, ${barText(bar)}`;
}
