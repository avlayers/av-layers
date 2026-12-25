/** A cut through the airspace over a place: the ground along a line, and where the line runs through each zone. */
import { LOADING, ready, whole, type Airspace, type Reading } from '@av/feed';
import { boxAround, isUnder, roomOver, step, type Box, type Pos } from '@av/pilot';
import { by } from '@av/sky/math';
import { S } from '../core/state.ts';
import { feed, feedVersion } from '../core/world.ts';
import { middleOf, piecesIn, type Along, type Piece } from '../paint/zones.ts';

/** Half the length of the cut, m, how many pieces it is made of, and how fine the ground is, m. */
export const HALF = 13_000;
const PIECES = 104;
const GRID = 150;
/** A little more than the cut is loaded, shares of it. */
const AROUND = 1.05;

/** A zone the line runs through, and the pieces of the line inside. */
export interface Crossed {
  readonly zone: Airspace;
  readonly pieces: readonly Piece[];
}
export interface Cut {
  /** The ground along the line, metres from its middle. */
  readonly points: readonly Along[];
  readonly middle: Along;
  /** The lowest first. */
  readonly zones: readonly Crossed[];
}
const boxOf = (at: Pos): Box => boxAround(at, HALF * AROUND);
/** Past the edge of the known ground its last height goes on. */
type Unknown = Omit<Along, 'ground'> & { readonly ground: number | null };
function groundAlong(line: readonly Unknown[]): readonly Along[] {
  let last = line.find(({ ground }) => ground !== null)?.ground ?? 0;
  return line.map(({ metres, at, ground }) => {
    last = ground ?? last;
    return { metres, at, ground: last };
  });
}
let held: { readonly key: string; readonly cut: Cut } | null = null;
/** The cut on the screen, once the ground and the airspace under it are known. */
export function cutNow(): Reading<Cut> {
  const { zone } = S;
  if (!zone) return LOADING;
  const { at, azimuth } = zone;
  const relief = whole(feed().relief(boxOf(at), GRID));
  const airspace = whole(feed().airspace(boxOf(at)));
  if (relief.state !== 'ready') return relief;
  if (airspace.state !== 'ready') return airspace;
  const key = [...at, azimuth, feedVersion()].join();
  if (held?.key === key) return ready(held.cut);
  const line = Array.from({ length: PIECES + 1 }, (_, i) => {
    const metres = -HALF + (2 * HALF * i) / PIECES;
    const place = step(at, azimuth, metres);
    return { metres, at: place, ground: relief.value.at(...place) };
  });
  const points = groundAlong(line);
  const floorOf = ({ zone: one, pieces }: Crossed): number => roomOver(one, middleOf(pieces[0]!).ground)[0];
  const zones = airspace.value
    .map((one): Crossed => ({ zone: one, pieces: piecesIn(one, points) }))
    .filter(({ pieces }) => pieces.length > 0)
    .sort(by(floorOf));
  const cut = { points, middle: points[PIECES / 2]!, zones };
  held = { key, cut };
  return ready(cut);
}
/** The zone the page is about: the one that was picked, else the lowest over the place. */
export function zoneIn({ zones }: Cut): Crossed | null {
  const { at, id } = S.zone!;
  return zones.find(({ zone }) => zone.id === id) ?? zones.find(({ zone }) => isUnder(zone, at)) ?? zones[0] ?? null;
}
