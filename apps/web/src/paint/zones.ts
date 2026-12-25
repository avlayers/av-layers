/** Airspace seen from the side: which pieces of a line run through a zone, and the edges it has over them. */
import type { Airspace } from '@av/feed';
import { isUnder, roomOver, type Pos } from '@av/pilot';
import { shapes } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { U } from '../core/world.ts';

/** `D ` before heights of class D airspace. */
const tagOf = ({ cls }: Pick<Airspace, 'cls'>): string => (cls ? `${cls} ` : '');
export const zoneInk = ({ kind }: Pick<Airspace, 'kind'>): string => shapes.ZONES[kind].ink;
/** Class and heights of a zone: `D 0–2,900` where it is met on the ground, `D 2,900` where it is met from below. */
export const zoneWords = (
  zone: Airspace,
  [low, high]: ReturnType<typeof roomOver>,
  isOnGround: boolean,
  height = U().height
): string => tagOf(zone) + (isOnGround ? `0–${height(high)}` : height(low));

/** A place on a line: metres from its start, and the ground there, m above the sea. */
export interface Along {
  readonly metres: number;
  readonly at: Pos;
  readonly ground: number;
}
export type Piece = readonly Along[];
/** The pieces of a line inside of a zone, each up to the first place outside again. */
export function piecesIn(zone: Airspace, line: readonly Along[]): readonly Piece[] {
  const pieces: Along[][] = [];
  let open: Along[] | null = null;
  for (const place of line) {
    const isIn = isUnder(zone, place.at);
    if (isIn && !open) {
      open = [];
      pieces.push(open);
    }
    open?.push(place);
    if (!isIn) open = null;
  }
  return pieces;
}
export const middleOf = (piece: Piece): Along => piece[piece.length >> 1]!;

interface Paper {
  x(metres: number): number;
  y(z: number): number;
  readonly h: number;
}
type Point = readonly [x: number, y: number];
interface Band {
  /** Outline of the zone over the piece. */
  readonly d: string;
  readonly left: number;
  readonly wide: number;
  /** Upper and lower edge over the middle of the piece. */
  readonly top: number;
  readonly low: number;
}
/** An edge that counts from the ground goes up and down with it, every other one is level. */
export function bandOver(zone: Airspace, piece: Piece, { x, y, h }: Paper): Band {
  const edge = (which: 0 | 1, places: Piece): readonly Point[] =>
    places.map(({ metres, ground }) => [x(metres), clamp(y(roomOver(zone, ground)[which]), 0, h)]);
  const ends = [piece[0]!, piece.at(-1)!];
  const top = edge(1, zone.ceiling.overGround ? piece : ends);
  const low = edge(0, zone.floor.overGround ? piece : ends);
  const outline = [...top, ...[...low].reverse()].map(([px, py]) => `${f(px)} ${f(py)}`);
  const [from, to] = ends.map(({ metres }) => x(metres)) as [number, number];
  const middle = [middleOf(piece)];
  return {
    d: `M${outline.join('L')}Z`,
    left: Math.min(from, to),
    wide: Math.abs(to - from),
    top: edge(1, middle)[0]![1],
    low: edge(0, middle)[0]![1]
  };
}
