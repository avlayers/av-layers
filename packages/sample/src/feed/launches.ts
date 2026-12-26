/** The hours and weeks of the launches in view, and the hours of a list of places. */
import { mapReading, ready, unserved, valueOf, type Choice, type Feed, type LaunchWeek } from '@av/feed';
import { latLon, type Box, type LatLon, type Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { Cache } from '@av/sky/cache';
import type { Maps } from './maps.ts';
import { isInside, type Outside } from './outside.ts';
import type { Places } from './places.ts';
import type { Weeks } from './weeks.ts';

/** Greatest number of cached answers of each kind. */
const MAX = 80;
type Doors = Pick<Feed, 'launchHours' | 'hoursAt' | 'launchWeeks'>;
interface Sources {
  readonly outside: Outside;
  readonly maps: Maps;
  readonly places: Places;
  readonly weeks: Weeks;
}

export function createLaunchHours({ outside, maps, places, weeks }: Sources): Doors & { clear(): void } {
  const inView = new Cache<string, ReadonlyMap<string, Hour | null>>(MAX);
  const ofList = new Cache<string, readonly (Hour | null)[]>(MAX);
  const weeksInView = new Cache<string, readonly LaunchWeek[]>(MAX);
  const hourAt = (place: LatLon, ms: number, choice: Choice): Hour | null =>
    isInside(place) ? (weeks.at(place, choice).at(ms) ?? null) : null;
  const { clock } = outside;
  const weekOf = (spot: Spot, choice: Choice): LaunchWeek => {
    const landing = valueOf(places.landing(spot));
    const below = landing && { landing: { alt: landing.alt, week: weeks.at(latLon(landing.at), choice) } };
    return { spot, week: weeks.at(spot, choice), ...below };
  };
  const launchesIn = (view: Box) => {
    const spots = places.inView(view);
    return { spots, ids: spots.map(({ id }) => id).join() };
  };
  return {
    launchHours: (view, ms, choice) =>
      mapReading(maps.over(clock.t(ms), choice), () => {
        const { spots, ids } = launchesIn(view);
        const { model, before = 0 } = choice;
        const key = [ms, model, before, ids].join('|');
        return inView.of(key, () => new Map(spots.map(spot => [spot.id, hourAt(spot, ms, choice)])));
      }),
    hoursAt: (list, ms, choice) =>
      mapReading(maps.over(clock.t(ms), choice), () => {
        const { model, before = 0 } = choice;
        const key = [ms, model, before, ...list.map(({ lat, lon }) => `${lat},${lon}`)].join('|');
        return ofList.of(key, () => list.map(place => hourAt(place, ms, choice)));
      }),
    launchWeeks(view, choice) {
      if (outside.gaps) return unserved('launch-weeks');
      const { spots, ids } = launchesIn(view);
      const { model, before = 0 } = choice;
      const make = () => spots.map(spot => weekOf(spot, choice));
      return outside.shut() ?? ready(weeksInView.of([model, before, ids].join('|'), make));
    },
    clear() {
      for (const kept of [inView, ofList, weeksInView]) kept.clear();
    }
  };
}
