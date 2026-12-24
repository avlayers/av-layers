/** Hours and weeks at the launches in view, and hours at the places of a list. */
import { mapReading, ready, unserved, type Box, type Choice, type Feed, type Week } from '@av/feed';
import type { LatLon, Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { Kept } from './kept.ts';
import type { Maps } from './maps.ts';
import { isInside, type Outside } from './outside.ts';
import type { Places } from './places.ts';
import type { Weeks } from './weeks.ts';

/** Answers of each kind that are kept. */
const MOST = 80;
type Doors = Pick<Feed, 'launchHours' | 'hoursAt' | 'launchWeeks'>;
interface Sources {
  readonly outside: Outside;
  readonly maps: Maps;
  readonly places: Places;
  readonly weeks: Weeks;
}

export function createLaunchHours({ outside, maps, places, weeks }: Sources): Doors & { clear(): void } {
  const inView = new Kept<ReadonlyMap<string, Hour | null>>(MOST);
  const ofList = new Kept<readonly (Hour | null)[]>(MOST);
  const weeksInView = new Kept<readonly { readonly spot: Spot; readonly week: Week }[]>(MOST);
  const hourAt = (place: LatLon, t: number, choice: Choice): Hour | null =>
    isInside(place) ? (weeks.at(place, choice).at(t) ?? null) : null;
  const launchesIn = (view: Box) => {
    const spots = places.inView(view);
    return { spots, ids: spots.map(({ id }) => id).join() };
  };
  return {
    launchHours: (view, t, choice) =>
      mapReading(maps.over(t, choice), () => {
        const { spots, ids } = launchesIn(view);
        const { model, before = 0 } = choice;
        const key = [t, model, before, ids].join('|');
        return inView.of(key, () => new Map(spots.map(spot => [spot.id, hourAt(spot, t, choice)])));
      }),
    hoursAt: (list, t, choice) =>
      mapReading(maps.over(t, choice), () => {
        const { model, before = 0 } = choice;
        const key = [t, model, before, ...list.map(({ lat, lon }) => `${lat},${lon}`)].join('|');
        return ofList.of(key, () => list.map(place => hourAt(place, t, choice)));
      }),
    launchWeeks(view, choice) {
      if (outside.gaps) return unserved('launch-weeks');
      const { spots, ids } = launchesIn(view);
      const { model, before = 0 } = choice;
      const make = () => spots.map(spot => ({ spot, week: weeks.at(spot, choice) }));
      return outside.shut() ?? ready(weeksInView.of([model, before, ids].join('|'), make));
    },
    clear() {
      for (const kept of [inView, ofList, weeksInView]) kept.clear();
    }
  };
}
