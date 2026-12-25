/** A glide on the map: how far a wing gets from a point, what it arrives with, and what stands in the way. */
import { binds, isClosed, isUnder, roomOver, type AirZone } from './airspace.ts';
import type { Call, Reason, Verdict } from './call/index.ts';
import { metresPerUnit, type Pos } from './geo.ts';
import { fly, pathTo, reach, type Ground, type Reach, type WindAt, type Wing } from './glide.ts';
import type { Relief } from './relief.ts';

/** Cell size in world units (about 150 m in the Alps) and cells to each side; twice the cell while a finger drags the start. */
const CELL = 2;
const SIDE = 86;
const QUICK_SIDE = 43;
/** From high up a glide leaves the first grid: look again with bigger cells, up to four times as far. */
const WIDEST = 4;
/** Unknown ground counts as a wall, so nothing is promised beyond it. */
const WALL = 9999;

export interface GlideMap {
  readonly at: Pos;
  /** Height the glide starts at, above sea level. */
  readonly alt: number;
  readonly wing: Wing;
  readonly spare: number;
  readonly reach: Reach;
  readonly ground: Ground;
  /** World units per cell, and cells to each side of the start. */
  readonly cell: number;
  readonly side: number;
  readonly wind: WindAt;
  readonly relief: Relief;
}

interface GlideStep {
  readonly metres: number;
  readonly z: number;
  readonly ground: number;
  readonly at: Pos;
}
export interface Glide {
  /** The goal is within reach, with room over everything on the way. */
  readonly ok: boolean;
  /** Bends of the best path, start first. */
  readonly path: readonly Pos[];
  readonly steps: readonly GlideStep[];
  /** Height above the ground on arrival; negative: this much too low. */
  readonly arrive: number;
  readonly metres: number;
  readonly minutes: number;
  /** Metres forward per metre down: what the goal asks for, and what the wing makes of this air. */
  readonly need: number;
  readonly have: number;
  /** Average tailwind, m/s. */
  readonly push: number;
  readonly low: { readonly height: number; readonly metres: number; readonly at: Pos } | null;
  readonly hit: { readonly metres: number; readonly at: Pos } | null;
}

function groundAround(relief: Relief, [x, y]: Pos, side: number, cell: number): Ground | null {
  const n = side * 2 + 1;
  const z = new Float32Array(n * n);
  const q = cell * 0.35;
  if (relief.at(x, y) === null) return null;
  for (let j = 0, k = 0; j < n; j++)
    for (let i = 0; i < n; i++, k++) {
      const a = x + (i - side) * cell;
      const b = y + (j - side) * cell;
      const here = relief.at(a, b);
      if (here === null) {
        z[k] = WALL;
        continue;
      }
      /* a ridge between two samples must not be flown through */
      const p = relief.at(a + q, b + q) ?? here;
      const r = relief.at(a - q, b - q) ?? here;
      z[k] = Math.max(here, 0.5 * (p + r));
    }
  return { n, cell: metresPerUnit(y) * cell, z };
}
const leaves = ({ height, ground: { n } }: Reach): boolean => {
  for (let i = 0; i < n; i++)
    if (height[i]! > 0 || height[(n - 1) * n + i]! > 0 || height[i * n]! > 0 || height[i * n + n - 1]! > 0) return true;
  return false;
};

/** `spare` is the height to have left at the goal. null while the ground is not known yet. */
export function glideMap(
  relief: Relief,
  at: Pos,
  alt: number,
  wing: Wing,
  wind: WindAt,
  spare: number,
  quick = false
): GlideMap | null {
  const side = quick ? QUICK_SIDE : SIDE;
  const small = quick ? CELL * 2 : CELL;
  for (let wide = 1; ; wide *= 2) {
    const ground = groundAround(relief, at, side, small * wide);
    if (!ground) return null;
    const found = reach(ground, alt, wing, wind, spare);
    if (wide >= WIDEST || !leaves(found))
      return { at, alt, wing, spare, reach: found, ground, cell: small * wide, side, wind, relief };
  }
}

/** Metres east and north of the start. */
type Corner = readonly [east: number, north: number];
/** Flies a line of corners over the real ground. */
function flyOver({ at: [x, y], alt, wing, spare, relief }: GlideMap, corners: readonly Corner[], wind: WindAt): Glide {
  const metres = metresPerUnit(y);
  const back = (east: number, north: number): Pos => [x + east / metres, y - north / metres];
  const ground = (east: number, north: number): number => relief.at(...back(east, north)) ?? WALL;
  const { steps, low, clears, hit, ...flown } = fly(corners, alt, wing, ground, wind, spare);
  return {
    ...flown,
    ok: clears && !hit,
    path: corners.map(corner => back(...corner)),
    steps: steps.map(step => ({ metres: step.m, z: step.z, ground: step.ground, at: back(step.east, step.north) })),
    low: low && { height: low.height, metres: low.m, at: back(low.east, low.north) },
    hit: hit && { metres: hit.m, at: back(hit.east, hit.north) }
  };
}
/** Shorter than this is no glide, m. */
const SHORTEST_M = 10;
/** Flies the best path to a goal and measures it. null for a goal outside of what was looked at, and for one under the start. */
export function glideTo(map: GlideMap, goal: Pos): Glide | null {
  const { cell, side } = map;
  const [x, y] = map.at;
  const { n } = map.reach.ground;
  const metres = metresPerUnit(y);
  const i = Math.round((goal[0] - x) / cell) + side;
  const j = Math.round((goal[1] - y) / cell) + side;
  if (i < 0 || j < 0 || i >= n || j >= n) return null;
  const end: Corner = [(goal[0] - x) * metres, (y - goal[1]) * metres];
  if (Math.hypot(...end) < SHORTEST_M) return null;
  const bends = pathTo(map.reach, j * n + i);
  if (!bends) return { ...flyOver(map, [[0, 0], end], map.wind), ok: false };
  return flyOver(map, bends.length > 1 ? [...bends.slice(0, -1), end] : [[0, 0], end], map.wind);
}
/** Flies the same line again in other wind: the next hour, or still air. */
export function glideAgain(map: GlideMap, { path }: Glide, wind: WindAt): Glide {
  const [x, y] = map.at;
  const metres = metresPerUnit(y);
  const corners = path.map(([a, b]): Corner => [(a - x) * metres, (y - b) * metres]);
  return flyOver(map, corners, wind);
}

/** Height left at the goal alone: too low, only just, or fine with 100 m on top. */
export function margin(glide: Glide | null, spare: number): Exclude<Verdict, 'unknown'> {
  if (!glide?.ok || glide.arrive < spare) return 'no';
  return glide.arrive < spare + 100 ? 'care' : 'ok';
}

/** The airspace the line flies into: the first closed zone, or else the first of any kind. A notice changes nothing. */
export function zoneOnWay<Z extends AirZone>({ steps }: Glide, zones: readonly Z[]): Z | null {
  const isIn = (zone: Z, { z, ground, at }: GlideStep): boolean => {
    const [low, high] = roomOver(zone, ground);
    return z >= low && z <= high && isUnder(zone, at);
  };
  const first = (some: readonly Z[]): Z | null => {
    for (const step of steps) {
      const zone = some.find(item => isIn(item, step));
      if (zone) return zone;
    }
    return null;
  };
  return first(zones.filter(isClosed)) ?? first(zones.filter(binds));
}

type GlideReason = Reason | 'too-low' | 'just';
/** What forbids it, then what nobody knows, then what asks for care on the way, and last what the launch warns of. */
export function glideCall(
  glide: Glide | null,
  spare: number,
  zone: Pick<AirZone, 'kind'> | null,
  start: Call | null
): { readonly verdict: Verdict; readonly reason: GlideReason | null } {
  if (start?.verdict === 'no') return start;
  const left = margin(glide, spare);
  if (left === 'no') return { verdict: 'no', reason: 'too-low' };
  if (zone && isClosed(zone)) return { verdict: 'no', reason: 'airspace' };
  if (start?.verdict === 'unknown') return start;
  if (zone) return { verdict: 'care', reason: 'airspace' };
  if (left === 'care') return { verdict: 'care', reason: 'just' };
  return start?.verdict === 'care' ? { verdict: 'care', reason: start.reason } : { verdict: 'ok', reason: null };
}
