/** One hour of launches from map data, with the wind at their landings. */
import { known, valueOf, type Landing } from '@av/feed';
import { latLon, windOnLanding, type Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { fullHour } from './clock.ts';
import { chosen, dataVersion, feed } from './feed.ts';
import { landingAt } from './forecast.ts';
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
/** Joins the hours of a launch and of its landing, if that is known. The launch is loading until both are there. */
export function joined(hour: Known, below: Below | undefined): LaunchHour {
  if (!below || !hour) return { hour };
  if (below.hour === undefined) return { hour: undefined };
  return { hour, landing: (below.hour && windOnLanding(below.hour, below.alt)?.speed) ?? null };
}
/** The hour at the known landings of some launches, by launch. */
function hoursBelow(spots: readonly Spot[], ms: number): ReadonlyMap<string, Below> {
  const landings = spots.flatMap(spot => {
    const landing = valueOf(landingAt(spot));
    return landing ? [{ id: spot.id, ...landing }] : [];
  });
  if (!landings.length) return new Map();
  const places = landings.map(({ at, alt }) => ({ ...latLon(at), alt, flat: true }));
  const hours = known(feed().hoursAt(places, ms, chosen()));
  return new Map(landings.map(({ id, alt }, i) => [id, { alt, hour: hours && hours[i] }]));
}
/** Adds the wind at their landings to the hours of some launches. */
export function withLandings(spots: readonly Spot[], hours: readonly Known[], ms: number): readonly LaunchHour[] {
  const below = hoursBelow(spots, ms);
  return spots.map(({ id }, i) => joined(hours[i], below.get(id)));
}

type HourOf = (id: string) => LaunchHour;
function hoursInView(ms: number): HourOf {
  const view = viewBox();
  const hours = known(feed().launchHours(view, ms, chosen()));
  if (!hours) return () => ({ hour: hours });
  const spots = valueOf(feed().launches(view)) ?? [];
  const all = withLandings(
    spots,
    spots.map(({ id }) => hours.get(id)),
    ms
  );
  const own = new Map(spots.map(({ id }, i) => [id, all[i]!]));
  return id => own.get(id) ?? { hour: undefined };
}
let cached: { readonly key: string; readonly hourOf: HourOf } | null = null;
/* the feed is asked again in every draw, so it knows which data are visible */
beforeDraw(() => {
  cached = null;
});
/** The hour of a launch in view. */
export function launchHour({ id }: Spot, t: number): LaunchHour {
  const ms = fullHour(t);
  const key = [...viewBox(), ms, S.model, dataVersion()].join('|');
  if (cached?.key !== key) cached = { key, hourOf: hoursInView(ms) };
  return cached.hourOf(id);
}
