/** A cut through the airspace over a place: the ground along a line, and where the line runs through each zone. */
import { missing, valueOf, type Airspace, type Reading } from '@av/feed';
import { boxAround, inRing, step, type Box, type Pos } from '@av/pilot';
import { by } from '@av/sky/math';
import { S } from '../core/state.ts';
import { feed } from '../core/world.ts';
import { spansIn, type Along, type Span } from '../paint/section.ts';

/** Half the length of the cut, m, how many pieces it is made of, and how fine the ground is, m. */
export const HALF = 13_000;
const PIECES = 104;
const GRID = 150;
/** A little more than the cut is loaded, shares of it. */
const AROUND = 1.05;

interface Ground extends Along {
  readonly ground: number;
}
/** A zone the line runs through, and where, in metres from its middle. */
export interface Crossed {
  readonly zone: Airspace;
  readonly spans: readonly Span[];
}
export interface Cut {
  readonly points: readonly Ground[];
  readonly middle: Ground;
  /** The lowest first. */
  readonly zones: readonly Crossed[];
}
const boxOf = (at: Pos): Box => boxAround(at, HALF * AROUND);
/** What the cut waits for. */
export const cutWaits = (): Reading<never> | null =>
  S.zone && missing(feed().airspace(boxOf(S.zone.at)), feed().relief(boxOf(S.zone.at), GRID));

/** Past the edge of the known ground its last height goes on. */
function groundAlong(line: readonly (Along & { readonly ground: number | null })[]): readonly Ground[] {
  let last = line.find(({ ground }) => ground !== null)?.ground ?? 0;
  return line.map(({ metres, at, ground }) => {
    last = ground ?? last;
    return { metres, at, ground: last };
  });
}
let held: { readonly key: string; readonly cut: Cut } | null = null;
/** null until the ground is known. */
export function cutNow(): Cut | null {
  const { zone } = S;
  if (!zone) return null;
  const { at, azimuth } = zone;
  const relief = feed().relief(boxOf(at), GRID);
  const airspace = feed().airspace(boxOf(at));
  const key = [...at, azimuth, relief.state, airspace.state].join();
  if (held?.key === key) return held.cut;
  if (relief.state !== 'ready') return null;
  const line = Array.from({ length: PIECES + 1 }, (_, i) => {
    const metres = -HALF + (2 * HALF * i) / PIECES;
    const place = step(at, azimuth, metres);
    return { metres, at: place, ground: relief.value.at(...place) };
  });
  const points = groundAlong(line);
  const zones = (valueOf(airspace) ?? [])
    .map((one): Crossed => ({ zone: one, spans: spansIn(one, points) }))
    .filter(({ spans }) => spans.length > 0)
    .sort(by(one => one.zone.low));
  const cut = { points, middle: points[PIECES / 2]!, zones };
  held = { key, cut };
  return cut;
}
/** The zone the page is about: the one that was picked, else the lowest over the place. */
export function zoneIn({ zones }: Cut): Crossed | null {
  const { at, name } = S.zone!;
  const isOver = ({ zone }: Crossed): boolean => zone.rings.some(ring => inRing(at, ring));
  return zones.find(({ zone }) => zone.name === name) ?? zones.find(isOver) ?? zones[0] ?? null;
}
