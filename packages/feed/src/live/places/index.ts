/** Listed launches, any place on the map, and the search. */
import {
  bareSpot,
  isBare,
  placeId,
  spotOn,
  spotReach,
  squareAround,
  xy,
  type Box,
  type LatLon,
  type Pos,
  type Relief,
  type Spot
} from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { blank, LOADING, mapReading, ready, valueOf, type Reading } from '../../reading.ts';
import type { RequestCache } from '../requests.ts';
import { createFind } from './find.ts';
import { createSquares, sitesFrom, type Row } from './squares.ts';

interface PlacesOptions {
  readonly requests: RequestCache;
  /** Address of the launch files. */
  readonly base: string;
  readonly fetchImpl: typeof fetch;
  readonly relief: (view: Box, cell: number) => Reading<Relief>;
  /** The launches of a view load their terrain after this. */
  readonly landAfter: Promise<unknown>;
}
/** Resolution of the terrain at a place, m. */
const FINE = 30;
/** Largest view, units, that loads terrain for launches without listed directions, one in eight. The map shows the same tiles there. */
const NEAR = 700;

export function createPlaces({ requests, base, fetchImpl, relief, landAfter }: PlacesOptions) {
  const load = sitesFrom(base, fetchImpl);
  const rowsIn = createSquares(requests, load);
  const terrainAt = (at: Pos): Reading<Relief> => relief(squareAround(at, spotReach(at)), FINE);
  let isHeld = true;
  void landAfter.then(() => {
    isHeld = false;
    requests.notify();
  });
  /** The terrain at a launch. Null in a wide view, which would need too much of it. Few launches have no listed height. */
  const terrainIn = (isNear: boolean, { at, alt }: Row): Reading<Relief> | null => {
    if (!isNear && alt !== undefined) return null;
    return isHeld ? LOADING : terrainAt(at);
  };
  const spots = new Cache<string, Spot>(4000);
  /* those that need terrain, as long as they have none, and the ones of them that wait for none, by id */
  const bare = new Cache<string, Spot>(4000);
  const groundless = new Set<string>();
  /** A launch as listed, or with its terrain. Until that has loaded, and in a wide view, its wind directions are not known. */
  const spotFor = (row: Row, isNear: boolean): Spot => {
    const known = spots.get(row.id);
    if (known) return known;
    const own = bare.get(row.id);
    const listed = own ? null : spotOn(null, row);
    if (listed) return spots.put(row.id, listed);
    const land = terrainIn(isNear, row);
    const spot = land && spotOn(valueOf(land), row);
    if (spot) return spots.put(row.id, spot);
    if (land?.state === 'loading') groundless.delete(row.id);
    else groundless.add(row.id);
    return own ?? bare.put(row.id, bareSpot(row));
  };
  /* returns the same list for the same launches, so views can compare it by identity */
  const lists = new Cache<string, readonly Spot[]>(20);
  const listOf = (all: readonly Spot[]): readonly Spot[] =>
    lists.of(all.map(spot => `${spot.id}:${isBare(spot) ? '' : spot.alt}`).join(), () => all);
  const pins = new Cache<string, Spot>(40);
  return {
    launches(view: Box): Reading<readonly Spot[]> {
      const isNear = Math.max(view[2] - view[0], view[3] - view[1]) < NEAR;
      return mapReading(rowsIn(view), rows => listOf(rows.map(row => spotFor(row, isNear))));
    },
    /** Whether a launch has no terrain and waits for none, so it cannot be assessed. */
    isLost: ({ id }: Spot): boolean => groundless.has(id),
    /** Only the position of `place` counts. A saved place has no height yet. */
    spot({ lat, lon }: LatLon, name = ''): Reading<Spot> {
      const at = xy(lat, lon);
      const land = terrainAt(at);
      if (land.state !== 'ready') return land;
      const id = placeId({ lat, lon });
      const make = () => spotOn(land.value, { lat, lon, id, name, area: '', kind: 'pin' });
      const spot = pins.of(`${id} ${name}`, make, [land.value]);
      return spot ? ready(spot) : (land.rest ?? blank('outside'));
    },
    find: createFind(requests, load)
  };
}
export type Places = ReturnType<typeof createPlaces>;
