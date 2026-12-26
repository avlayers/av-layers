/** One hour of launches from map data, with the wind at their landings. */
import { known, valueOf, type Landing, type Reading } from '@av/feed';
import { latLon, windOnLanding, type Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { fullHour } from './clock.ts';
import { chosen, dataVersion, feed, viewFeed } from './feed.ts';
import { landingOf } from './forecast.ts';
import { beforeDraw } from './run.ts';
import { S } from './state.ts';
import { viewBox } from './view.ts';

/** Null without a forecast, undefined while it is loading. */
type Known = Hour | null | undefined;
export interface LaunchHour {
  readonly hour: Known;
  /** Wind at the landing, m/s; null if it is not known. Absent without a known landing. */
  readonly landing?: number | null;
}
/** The height of a landing, m above the sea, and the hour there. */
interface Below extends Pick<Landing, 'alt'> {
  readonly hour: Known;
}
/** Joins the hours of a launch and of its landing. The launch is loading until both are there. The landing is null if it did not load. */
export function joined(hour: Known, below: Below | null | undefined): LaunchHour {
  if (!hour || below === undefined) return { hour };
  if (!below) return { hour, landing: null };
  if (below.hour === undefined) return { hour: undefined };
  return { hour, landing: (below.hour && windOnLanding(below.hour, below.alt)?.speed) ?? null };
}
/** The hours at the landings of some launches, in their order. */
function hoursBelow(spots: readonly Spot[], ms: number): readonly (Below | null | undefined)[] {
  const landings = spots.map(landingOf);
  const found = landings.filter(landing => landing != null);
  const places = found.map(({ at, alt }) => ({ ...latLon(at), alt }));
  const hours = found.length ? known(feed().hoursAt(places, ms, chosen())) : null;
  return landings.map(landing => landing && { alt: landing.alt, hour: hours && hours[found.indexOf(landing)] });
}
/** Adds the wind at their landings to the hours of some launches. */
export function withLandings(spots: readonly Spot[], hours: readonly Known[], ms: number): readonly LaunchHour[] {
  const below = hoursBelow(spots, ms);
  return hours.map((hour, i) => joined(hour, below[i]));
}

/** The launches of a view at an hour. */
interface InView {
  readonly key: string;
  readonly answer: Reading<unknown>;
  readonly hourOf: (id: string) => LaunchHour;
}
function hoursInView(key: string, ms: number): InView {
  const view = viewBox();
  const answer = viewFeed().launchHours(view, ms, chosen());
  const hours = known(answer);
  if (!hours) return { key, answer, hourOf: () => ({ hour: hours }) };
  const spots = valueOf(viewFeed().launches(view)) ?? [];
  const all = withLandings(
    spots,
    spots.map(({ id }) => hours.get(id)),
    ms
  );
  const own = new Map(spots.map(({ id }, i) => [id, all[i]!]));
  return { key, answer, hourOf: id => own.get(id) ?? { hour: undefined } };
}
let cached: InView | null = null;
/* the feed is asked again in every draw, so it knows which data are visible */
beforeDraw(() => {
  cached = null;
});
function inView(t: number): InView {
  const ms = fullHour(t);
  const key = [...viewBox(), ms, S.model, dataVersion()].join('|');
  if (cached?.key !== key) cached = hoursInView(key, ms);
  return cached;
}
/** The hour of a launch in view. */
export const launchHour = ({ id }: Spot, t: number): LaunchHour => inView(t).hourOf(id);
/** The state of the hours of all launches in view. */
export const launchHoursReading = (): Reading<unknown> => inView(S.t).answer;
