/** Launches, landings, lifts and names of the region. */
import { blank, ready, unserved, type Found, type Landing, type Reading } from '@av/feed';
import {
  distance,
  latLon,
  metresPerUnit,
  spotOn,
  xy,
  type Box,
  type LatLon,
  type Pos,
  type Relief,
  type Spot
} from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { minBy } from '@av/sky/math';
import { ORIGIN, pointsOf, type SampleMap } from '../ground.ts';
import { LANDINGS, LAUNCHES, sectorsOf } from '../region.ts';
import { isInside, local, type Outside } from './outside.ts';

/** Greatest difference in height and distance between a launch and its landing, m. */
const MIN_DROP = 150;
const LANDING_REACH = 9000;
/** A place on the map gets the name of a summit or town within this distance, m. */
const SUMMIT_REACH = 600;
const TOWN_REACH = 6000;
/** Greatest distance to a lift, m. */
const LIFT_REACH = 1500;
const MAX_FOUND = 24;
const RANK: Readonly<Record<Found['kind'], number>> = { launch: 0, town: 1, summit: 2, spot: 3 };

interface Named {
  readonly name: string;
  readonly at: Pos;
}
export const inBox =
  ([x0, y0, x1, y1]: Box) =>
  ({ at: [x, y] }: { readonly at: Pos }): boolean =>
    x >= x0 && x <= x1 && y >= y0 && y <= y1;
/** The nearest one of a list within `reach` metres. */
const nearest = <T extends { readonly at: Pos }>(list: readonly T[], at: Pos, reach: number): T | null => {
  const item = minBy(list, one => distance(one.at, at));
  return item && distance(item.at, at) < reach ? item : null;
};
const namesOf = (rows: readonly (readonly [x: number, y: number, name: string, ...rest: number[]])[]): Named[] =>
  rows.map(([x, y, name]) => ({ name, at: [ORIGIN[0] + x, ORIGIN[1] + y] }));
/** Whether a word of the name starts with the text. */
const startsWith = (name: string, query: string): boolean => {
  const lower = name.toLowerCase();
  return lower.startsWith(query) || lower.split(/[\s-]/).some(word => word.startsWith(query));
};
export function createPlaces(outside: Outside, relief: Relief, map: SampleMap) {
  const launches: readonly Spot[] = LAUNCHES.flatMap(([id, name, area, lat, lon, alt, sectors, guessed, , tow]) => {
    const place = { id, name, area, lat, lon, alt, kind: 'launch', sectors: sectorsOf(sectors), guessed: !!guessed };
    return spotOn(relief, { ...place, kind: 'launch', ...(tow && { flat: true }) }) ?? [];
  });
  const landingOf = new Map(LAUNCHES.map(([id, , , , , , , , landing]) => [id, landing]));
  const landings = Object.entries(LANDINGS).map(([id, [name, lat, lon, alt]]) => ({ id, name, alt, at: xy(lat, lon) }));
  const towns = namesOf(map.places);
  const summits = namesOf(map.peaks);
  const lifts = map.lifts.flatMap(pointsOf);

  const landingFor = (spot: Spot): Landing | null => {
    if (spot.flat) return null;
    const listed = landingOf.get(spot.id);
    if (listed !== undefined) return landings.find(({ id }) => id === listed) ?? null;
    const below = landings.filter(({ alt }) => spot.alt - alt > MIN_DROP);
    return nearest(below, spot.at, LANDING_REACH);
  };
  const views = new Cache<string, readonly Spot[]>(80);
  const inView = (view: Box): readonly Spot[] => {
    const list = launches.filter(inBox(view));
    return views.of(list.map(({ id }) => id).join(), () => list);
  };
  return {
    inView,
    landing: (spot: Spot): Reading<Landing | null> => (outside.gaps ? unserved('landings') : ready(landingFor(spot))),
    landings: (view: Box): Reading<readonly Landing[]> =>
      outside.gaps ? unserved('landings') : ready(landings.filter(inBox(view))),
    /** Any place on the map. */
    spot(place: LatLon, name?: string): Reading<Spot> {
      if (!isInside(place)) return blank('outside');
      const at = xy(place.lat, place.lon);
      const near = nearest(summits, at, SUMMIT_REACH) ?? nearest(towns, at, TOWN_REACH);
      const spot = spotOn(relief, {
        ...place,
        id: `${place.lat.toFixed(5)},${place.lon.toFixed(5)}`,
        name: name ?? near?.name ?? '',
        area: '',
        kind: 'pin'
      });
      return spot ? ready(spot) : blank('outside');
    },
    /** Distance to the nearest lift, m. */
    lift(place: LatLon): Reading<number | null> {
      if (outside.gaps) return unserved('lifts');
      const at = xy(place.lat, place.lon);
      const [x, y] = local(at);
      const units = lifts.reduce((min, [a, b]) => Math.min(min, Math.hypot(a - x, b - y)), Infinity);
      const metres = units * metresPerUnit(at[1]);
      return ready(metres < LIFT_REACH ? metres : null);
    },
    get finds(): readonly Found['kind'][] {
      return outside.gaps ? ['launch', 'town'] : ['launch', 'town', 'summit'];
    },
    find(text: string, near: LatLon): Reading<readonly Found[]> {
      const query = text.trim().toLowerCase();
      const from = xy(near.lat, near.lon);
      const named = (kind: 'town' | 'summit', list: readonly Named[]) =>
        list
          .filter(({ name }) => startsWith(name, query))
          .map(({ name, at }) => ({ kind, name, area: '', place: latLon(at), far: distance(at, from) }));
      const found = [
        ...launches
          .filter(({ name, area }) => startsWith(name, query) || startsWith(area, query))
          .map(({ name, area, lat, lon, at }) => ({
            kind: 'launch' as const,
            name,
            area,
            place: { lat, lon },
            far: distance(at, from)
          })),
        ...(query ? named('town', towns) : []),
        ...(query && !outside.gaps ? named('summit', summits) : [])
      ];
      return ready(found.sort((a, b) => RANK[a.kind] - RANK[b.kind] || a.far - b.far).slice(0, MAX_FOUND));
    }
  };
}
export type Places = ReturnType<typeof createPlaces>;
