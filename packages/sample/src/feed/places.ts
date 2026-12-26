/** Launches, landings, lifts and names of the region. */
import { blank, ready, unserved, type Found, type Landing, type Reading } from '@av/feed';
import {
  distance,
  latLon,
  metresPerUnit,
  placeId,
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
/** Greatest distance to a lift, m. */
const LIFT_REACH = 1500;
const MAX_FOUND = 24;
/** Greatest number of cached answers of each kind. */
const MAX = 80;
const RANK: Readonly<Record<Found['kind'], number>> = { launch: 0, town: 1, summit: 2, spot: 3 };

/** Something to search for. */
interface Entry {
  readonly found: Found;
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
type NamedPoint = readonly [x: number, y: number, name: string, ...rest: number[]];
const namesOf = (kind: Found['kind'], rows: readonly NamedPoint[]): readonly Found[] =>
  rows.map(([x, y, name]) => ({ kind, name, area: '', place: latLon([ORIGIN[0] + x, ORIGIN[1] + y]) }));
/** Whether a word of the name starts with the text. */
const startsWith =
  (query: string) =>
  (name: string): boolean => {
    const lower = name.toLowerCase();
    return lower.startsWith(query) || lower.split(/[\s-]/).some(word => word.startsWith(query));
  };
/** The items in a view. Two views with the same items have the same list. */
function viewOf<T extends { readonly id: string; readonly at: Pos }>(items: readonly T[]) {
  const lists = new Cache<string, readonly T[]>(MAX);
  return (view: Box): readonly T[] => {
    const list = items.filter(inBox(view));
    return lists.of(list.map(({ id }) => id).join(), () => list);
  };
}
export function createPlaces(outside: Outside, relief: Relief, map: SampleMap) {
  const launches: readonly Spot[] = LAUNCHES.flatMap(([id, name, area, lat, lon, alt, sectors, guessed, , tow]) => {
    const place = { id, name, area, lat, lon, alt, kind: 'launch', sectors: sectorsOf(sectors), guessed: !!guessed };
    return spotOn(relief, { ...place, kind: 'launch', ...(tow && { flat: true }) }) ?? [];
  });
  const landingOf = new Map(LAUNCHES.map(([id, , , , , , , , landing]) => [id, landing]));
  const landings = Object.entries(LANDINGS).map(([id, [name, lat, lon, alt]]) => ({ id, name, alt, at: xy(lat, lon) }));
  const lifts = map.lifts.flatMap(pointsOf);

  const landingFor = (spot: Spot): Landing | null => {
    if (spot.flat) return null;
    const listed = landingOf.get(spot.id);
    if (listed !== undefined) return landings.find(({ id }) => id === listed) ?? null;
    const below = landings.filter(({ alt }) => spot.alt - alt > MIN_DROP);
    return nearest(below, spot.at, LANDING_REACH);
  };
  const launchesIn = viewOf(launches);
  const landingsIn = viewOf(landings);
  const pins = new Cache<string, Spot>(MAX);

  const entries: readonly Entry[] = [
    ...launches.map(({ name, area, lat, lon }) => ({ kind: 'launch', name, area, place: { lat, lon } }) as const),
    ...namesOf('town', map.places),
    ...namesOf('summit', map.peaks)
  ].map(found => ({ found, at: xy(found.place.lat, found.place.lon) }));
  const kinds = (): readonly Found['kind'][] => (outside.gaps ? ['launch', 'town'] : ['launch', 'town', 'summit']);
  /** The nearest ones first. Without a text only launches. */
  function search(query: string, near: LatLon): readonly Found[] {
    const from = xy(near.lat, near.lon);
    const wanted = query ? kinds() : ['launch'];
    return entries
      .filter(({ found: { kind, name, area } }) => wanted.includes(kind) && [name, area].some(startsWith(query)))
      .sort((a, b) => RANK[a.found.kind] - RANK[b.found.kind] || distance(a.at, from) - distance(b.at, from))
      .slice(0, MAX_FOUND)
      .map(({ found }) => found);
  }
  const answers = new Cache<string, readonly Found[]>(MAX);
  return {
    inView: launchesIn,
    landing: (spot: Spot): Reading<Landing | null> => (outside.gaps ? unserved('landings') : ready(landingFor(spot))),
    landings: (view: Box): Reading<readonly Landing[]> =>
      outside.gaps ? unserved('landings') : ready(landingsIn(view)),
    /** Any place on the map. */
    spot(place: LatLon, name = ''): Reading<Spot> {
      if (!isInside(place)) return blank('outside');
      const id = placeId(place);
      const spot = pins.of(`${id} ${name}`, () => spotOn(relief, { ...place, id, name, area: '', kind: 'pin' }));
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
    get finds() {
      return kinds();
    },
    find(text: string, near: LatLon): Reading<readonly Found[]> {
      const query = text.trim().toLowerCase();
      const key = [query, near.lat, near.lon, outside.gaps].join('|');
      return ready(answers.of(key, () => search(query, near)));
    }
  };
}
export type Places = ReturnType<typeof createPlaces>;
