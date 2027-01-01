/** A route cut into short equal pieces, and the ground below them. */
import { perObject } from '@av/air/cache';
import type { Heights } from '../airspace.ts';
import { WEATHER_STEP_M, type Country } from '../country.ts';
import { between, distance, type Pos } from '../geo.ts';

/** Distance between two samples of the ground, m. */
const GROUND_M = 100;

/** An equal part of a leg. */
export interface Piece {
  readonly from: Pos;
  readonly to: Pos;
  readonly middle: Pos;
  /** Number of the leg, from 1. */
  readonly leg: number;
  readonly length: number;
  /** Its direction, a unit vector. */
  readonly east: number;
  readonly north: number;
}
function piecesOf(from: Pos, to: Pos, leg: number): readonly Piece[] {
  const metres = distance(from, to);
  const count = Math.max(2, Math.ceil(metres / WEATHER_STEP_M));
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const units = Math.hypot(dx, dy) || 1;
  return Array.from({ length: count }, (_, i) => ({
    from: between(from, to, i / count),
    to: between(from, to, (i + 1) / count),
    middle: between(from, to, (i + 0.5) / count),
    leg,
    length: metres / count,
    east: dx / units,
    north: -dy / units
  }));
}
/** Departure, wind and speed change while the immutable line stays the same. */
export const piecesAlong = perObject((points: readonly Pos[]): readonly Piece[] =>
  points.slice(1).flatMap((to, i) => piecesOf(points[i]!, to, i + 1))
);

/** The lowest and the highest ground. */
export const extentOf = (grounds: readonly number[]): Heights => [Math.min(...grounds), Math.max(...grounds)];
/** Heights of the ground from the beginning to the end of a piece; null if a part of it is not known. */
export function groundsOn({ from, to, length }: Piece, groundAt: Country['groundAt']): readonly number[] | null {
  const steps = Math.max(1, Math.ceil(length / GROUND_M));
  const grounds: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const ground = groundAt(between(from, to, i / steps));
    if (ground === null) return null;
    grounds.push(ground);
  }
  return grounds;
}
