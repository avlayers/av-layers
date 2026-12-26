/** A cut through the airspace over a place: the ground along a line, and the parts of the line in each zone. */
import { LOADING, ready, whole, type Airspace, type Reading } from '@av/feed';
import { boxAround, isUnder, limitsOver, step, type Box, type Pos, type Relief } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { by } from '@av/sky/math';
import { dataVersion, feed } from '../core/feed.ts';
import { S } from '../core/state.ts';
import { middleOf, piecesIn, type Along, type Piece } from '../paint/zones.ts';

/** Half the length of the cut, m, the number of its pieces, and the resolution of the ground, m. */
export const HALF = 13_000;
const PIECES = 104;
const GRID = 150;
/** The loaded area as a multiple of the cut. */
const AROUND = 1.05;

/** A zone and the parts of the line in it. */
export interface Crossed {
  readonly zone: Airspace;
  readonly pieces: readonly Piece[];
}
export interface Cut {
  /** `metres` counts from the middle of the line. */
  readonly points: readonly Along[];
  readonly middle: Along;
  /** Lowest first. */
  readonly zones: readonly Crossed[];
}
const areaAround = (at: Pos): Box => boxAround(at, HALF * AROUND);
/** Where the ground is not known, its last height continues. */
type Unknown = Omit<Along, 'ground'> & { readonly ground: number | null };
function groundAlong(line: readonly Unknown[]): readonly Along[] {
  let last = line.find(({ ground }) => ground !== null)?.ground ?? 0;
  return line.map(({ metres, at, ground }) => {
    last = ground ?? last;
    return { metres, at, ground: last };
  });
}
const cuts = new Cache<string, Cut>(4);
export function cutNow(): Reading<Cut> {
  const { zone } = S;
  if (!zone) return LOADING;
  const { at, azimuth } = zone;
  const relief = whole(feed().relief(areaAround(at), GRID));
  const airspace = whole(feed().airspace(areaAround(at)));
  if (relief.state !== 'ready') return relief;
  if (airspace.state !== 'ready') return airspace;
  const make = (): Cut => cutThrough(at, azimuth, relief.value, airspace.value);
  return ready(cuts.of([...at, azimuth, dataVersion()].join(), make));
}
function cutThrough(at: Pos, azimuth: number, relief: Relief, airspace: readonly Airspace[]): Cut {
  const line = Array.from({ length: PIECES + 1 }, (_, i) => {
    const metres = -HALF + (2 * HALF * i) / PIECES;
    const place = step(at, azimuth, metres);
    return { metres, at: place, ground: relief.at(...place) };
  });
  const points = groundAlong(line);
  const floorOf = ({ zone: one, pieces }: Crossed): number => limitsOver(one, middleOf(pieces[0]!).ground)[0];
  const zones = airspace
    .map((one): Crossed => ({ zone: one, pieces: piecesIn(one, points) }))
    .filter(({ pieces }) => pieces.length > 0)
    .sort(by(floorOf));
  return { points, middle: points[PIECES / 2]!, zones };
}
/** The selected zone, or else the lowest one over the place. */
export function zoneIn({ zones }: Cut): Crossed | null {
  const { at, id } = S.zone!;
  return zones.find(({ zone }) => zone.id === id) ?? zones.find(({ zone }) => isUnder(zone, at)) ?? zones[0] ?? null;
}
