/** Launches of the catalogue, places a pilot picks, and the search. */
import {
  bareSpot,
  isBare,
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
import { blank, lackOf, ready, valueOf, type Reading } from '../../reading.ts';
import type { Asks } from '../asks.ts';
import { createFind } from './find.ts';
import { createSquares, idOf, sitesFrom, type Row } from './squares.ts';

interface PlacesOptions {
  readonly asks: Asks;
  /** Where the launch files lie. */
  readonly base: string;
  readonly fetchImpl: typeof fetch;
  readonly relief: (view: Box, cell: number) => Reading<Relief>;
}
/** Metres between heights: for the marks of a view, and for a single place. A view narrower than `CLOSE` units gets the finer ones. */
const COARSE = 110;
const FINE = 30;
const CLOSE = 60;
const MOST_SPOTS = 4000;
const MOST_LISTS = 40;

/** The view widened to the ground a single place needs around it. */
function around([x0, y0, x1, y1]: Box): Box {
  const at: Pos = [(x0 + x1) / 2, (y0 + y1) / 2];
  const reach = Math.max(spotReach(at), (x1 - x0) / 2, (y1 - y0) / 2);
  return squareAround(at, reach);
}

export function createPlaces({ asks, base, fetchImpl, relief }: PlacesOptions) {
  const load = sitesFrom(base, fetchImpl);
  const rowsIn = createSquares(asks, load);
  /* a launch stands on its listed height, or else shows by its name until there is ground under it; it keeps its spot until there is finer ground */
  const spots = new Map<string, { readonly cell: number; readonly spot: Spot }>();
  const spotFor = (row: Row, ground: Relief | null, cell: number): Spot => {
    const held = spots.get(row.id);
    const isFiner = !held || (ground !== null && cell < held.cell);
    const spot = isFiner ? spotOn(ground, row) : null;
    if (!spot) return held?.spot ?? bareSpot(row);
    if (spots.size > MOST_SPOTS) spots.clear();
    spots.set(row.id, { cell: ground ? cell : Infinity, spot });
    return spot;
  };
  /* the same list for the same launches, so a screen can tell that nothing changed */
  const lists = new Map<string, readonly Spot[]>();
  const listOf = (all: readonly Spot[]): readonly Spot[] => {
    const key = all.map(spot => `${spot.id}:${isBare(spot) ? '' : spot.alt}`).join();
    const list = lists.get(key) ?? all;
    if (lists.size > MOST_LISTS) lists.clear();
    lists.set(key, list);
    return list;
  };
  /* lists with ground that will not come by waiting */
  const groundless = new WeakSet<readonly Spot[]>();
  return {
    launches(view: Box): Reading<readonly Spot[]> {
      const rows = rowsIn(view);
      if (rows.state !== 'ready' || !rows.value.length) return rows as Reading<readonly Spot[]>;
      const close = Math.max(view[2] - view[0], view[3] - view[1]) < CLOSE;
      const cell = close ? FINE : COARSE;
      const listed = rows.value.map(row => spotFor(row, null, cell));
      /* most launches need no ground for their mark */
      const isComplete = !close && !listed.some(isBare);
      const land = isComplete ? null : relief(close ? around(view) : view, cell);
      const list = listOf(land ? rows.value.map(row => spotFor(row, valueOf(land), cell)) : listed);
      if (land && lackOf(land)?.state === 'blank') groundless.add(list);
      else groundless.delete(list);
      return ready(list, rows.rest);
    },
    /** The launches of a list whose ground did not load: nothing can be said about them. */
    lost: (list: readonly Spot[]): readonly Spot[] => (groundless.has(list) ? list.filter(isBare) : []),
    spot(place: LatLon, name = ''): Reading<Spot> {
      const at = xy(place.lat, place.lon);
      const land = relief(squareAround(at, spotReach(at)), FINE);
      if (land.state !== 'ready') return land;
      const spot = spotOn(land.value, { ...place, id: idOf(place.lat, place.lon), name, area: '', kind: 'pin' });
      return spot ? ready(spot) : (land.rest ?? blank('outside'));
    },
    find: createFind(asks, load)
  };
}
export type Places = ReturnType<typeof createPlaces>;
