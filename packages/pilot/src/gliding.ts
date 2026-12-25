/** A glide on the map: the range from a point, the arrival height at a goal, and the obstacles on the way. */
import { binds, isClosed, isUnder, roomOver, type AirZone } from './airspace.ts';
import { zoneCheck } from './call/air.ts';
import { care, FINE, no, settle, type Known, type Settled } from './call/judge.ts';
import { metresPerUnit, type Pos } from './geo.ts';
import { fly, isReached, pathTo, reach, type Ground, type Reach, type WindAt, type Wing } from './glide.ts';
import type { Relief } from './relief.ts';

/** Cell size in world units, about 150 m in the Alps, and the number of cells to each side. The cells are twice as large while the start is dragged. */
const CELL = 2;
const SIDE = 86;
const QUICK_SIDE = 43;
/** If a glide leaves the grid, the search is repeated with larger cells, up to four times as far. */
const WIDEST = 4;
/** Unknown ground counts as a wall. */
const WALL = 9999;

export interface GlideMap {
  readonly at: Pos;
  /** Start height, m above the sea. */
  readonly alt: number;
  readonly wing: Wing;
  readonly goalHeight: number;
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
  /** The goal is within range, with enough height over all obstacles. */
  readonly ok: boolean;
  /** The search found the path. Otherwise it is the straight line to a goal out of range. */
  readonly isFound: boolean;
  /** Corners of the path, start first. */
  readonly path: readonly Pos[];
  readonly steps: readonly GlideStep[];
  /** Height above the ground on arrival; negative if the glide is too short. */
  readonly arrive: number;
  readonly metres: number;
  readonly minutes: number;
  /** The glide ratio that the goal needs, and the one of the wing in this air. */
  readonly need: number;
  readonly have: number;
  /** Mean tailwind, m/s. */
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
      /* the highest sample counts, so no ridge between two samples is missed */
      const p = relief.at(a + q, b + q) ?? here;
      const r = relief.at(a - q, b - q) ?? here;
      z[k] = Math.max(here, 0.5 * (p + r));
    }
  return { n, cell: metresPerUnit(y) * cell, z };
}
/** Whether the range includes a cell at the edge of the grid. */
const leaves = ({ height, ground: { n } }: Reach): boolean =>
  Array.from({ length: n }, (_, i) => [i, (n - 1) * n + i, i * n, i * n + n - 1])
    .flat()
    .some(k => isReached(height[k]!));

/** `goalHeight` is the least height at the goal. Null while the ground is not known. */
export function glideMap(
  relief: Relief,
  at: Pos,
  alt: number,
  wing: Wing,
  wind: WindAt,
  goalHeight: number,
  quick = false
): GlideMap | null {
  const side = quick ? QUICK_SIDE : SIDE;
  const small = quick ? CELL * 2 : CELL;
  for (let wide = 1; ; wide *= 2) {
    const ground = groundAround(relief, at, side, small * wide);
    if (!ground) return null;
    const found = reach(ground, alt, wing, wind, goalHeight);
    if (wide >= WIDEST || !leaves(found))
      return { at, alt, wing, goalHeight, reach: found, ground, cell: small * wide, side, wind, relief };
  }
}

/** Metres east and north of the start. */
type Corner = readonly [east: number, north: number];
/** Flies along corners over the terrain. */
function flyOver(map: GlideMap, corners: readonly Corner[], wind: WindAt, isFound: boolean): Glide {
  const { alt, wing, goalHeight, relief } = map;
  const [x, y] = map.at;
  const metres = metresPerUnit(y);
  const back = (east: number, north: number): Pos => [x + east / metres, y - north / metres];
  const ground = (east: number, north: number): number => relief.at(...back(east, north)) ?? WALL;
  const { steps, low, clears, hit, ...flown } = fly(corners, alt, wing, ground, wind, goalHeight, isFound);
  return {
    ...flown,
    isFound,
    ok: clears && !hit,
    path: corners.map(corner => back(...corner)),
    steps: steps.map(step => ({ metres: step.m, z: step.z, ground: step.ground, at: back(step.east, step.north) })),
    low: low && { height: low.height, metres: low.m, at: back(low.east, low.north) },
    hit: hit && { metres: hit.m, at: back(hit.east, hit.north) }
  };
}
/** Shortest glide, m. */
const SHORTEST_M = 10;
/** The best path to a goal. Null for a goal outside of the grid or below the start. */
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
  if (!bends) return { ...flyOver(map, [[0, 0], end], map.wind, false), ok: false };
  const way = bends.length > 1 ? [...bends.slice(0, -1), end] : [[0, 0] as const, end];
  return flyOver(map, way, map.wind, true);
}
/** The same path in other wind: the next hour, or still air. */
export function glideAgain(map: GlideMap, glide: Glide, wind: WindAt): Glide {
  if (wind === map.wind) return glide;
  const { path, isFound } = glide;
  const [x, y] = map.at;
  const metres = metresPerUnit(y);
  const corners = path.map(([a, b]): Corner => [(a - x) * metres, (y - b) * metres]);
  return flyOver(map, corners, wind, isFound);
}

/** The height at the goal: too low, in limits, or with less than 100 m to spare. */
export function margin(glide: Glide | null, goalHeight: number): Known {
  if (!glide?.ok || glide.arrive < goalHeight) return 'no';
  return glide.arrive < goalHeight + 100 ? 'care' : 'ok';
}

/** The airspace on the path: the first closed zone, or else the first zone of any kind. Notices do not count. */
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

/** `start` is the call of the launch, or of the air at the start. `zone` is undefined while airspace is still loading. */
export function glideCall(
  glide: Glide | null,
  goalHeight: number,
  zone: Pick<AirZone, 'kind'> | null | undefined,
  start: Settled
): Settled {
  const left = margin(glide, goalHeight);
  const height = { no: no('too-low'), care: care('just'), ok: FINE }[left];
  return settle([start, zoneCheck(zone), height]);
}
