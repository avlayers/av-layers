/** A glide on the map: the range from a point, the arrival height at a goal, and the obstacles on the way. */
import { isClosed, isRestrictive, isUnder, limitsOver, type AirZone } from './airspace.ts';
import { care, FINE, no, settle, type Known, type Settled } from './call/judge.ts';
import { LANDING, landingCheck } from './call/wind.ts';
import { zoneCheck } from './call/zone.ts';
import { metresPerUnit, type Pos } from './geo.ts';
import { fly, isReached, pathTo, reach, type GlideSetup, type Ground, type Reach, type WindAt } from './glide.ts';
import type { Limits } from './limits.ts';
import type { Relief } from './relief.ts';

/** Cell size in world units, about 150 m in the Alps, and the number of cells to each side. The cells are twice as large while the start is dragged. */
const CELL = 2;
const SIDE = 86;
const ROUGH_SIDE = 43;
/** If a glide leaves the grid, the search is repeated with larger cells, up to four times as far. */
const MAX_SCALE = 4;
/** Unknown ground counts as a wall. */
const WALL = 9999;

export interface GlideMap extends GlideSetup {
  readonly at: Pos;
  readonly reach: Reach;
  readonly ground: Ground;
  /** World units per cell, and cells to each side of the start. */
  readonly cell: number;
  readonly side: number;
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
  readonly arrivalHeight: number;
  readonly metres: number;
  readonly minutes: number;
  /** The glide ratio that the goal needs, and the one of the wing in this air. */
  readonly neededRatio: number;
  readonly wingRatio: number;
  /** Mean tailwind, m/s. */
  readonly tailwind: number;
  readonly lowest: { readonly height: number; readonly metres: number; readonly at: Pos } | null;
  readonly contact: { readonly metres: number; readonly at: Pos } | null;
}

/** The steps until the glide meets the ground. A step up to `grazes` m below it still counts, because pictures have a coarser ground. */
export const flownSteps = ({ steps, contact }: Glide, grazes: number): readonly GlideStep[] =>
  steps.filter(({ z, ground, metres }) => z > ground - grazes && (!contact || metres <= contact.metres));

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
const reachesEdge = ({ height, ground: { n } }: Reach): boolean =>
  Array.from({ length: n }, (_, i) => [i, (n - 1) * n + i, i * n, i * n + n - 1])
    .flat()
    .some(k => isReached(height[k]!));

/** Null while the ground is not known. */
export function glideMap(relief: Relief, at: Pos, setup: GlideSetup, isRough = false): GlideMap | null {
  const side = isRough ? ROUGH_SIDE : SIDE;
  const small = isRough ? CELL * 2 : CELL;
  for (let wide = 1; ; wide *= 2) {
    const ground = groundAround(relief, at, side, small * wide);
    if (!ground) return null;
    const found = reach(ground, setup);
    if (wide >= MAX_SCALE || !reachesEdge(found))
      return { ...setup, at, reach: found, ground, cell: small * wide, side, relief };
  }
}

/** Metres east and north of the start. */
type Corner = readonly [east: number, north: number];
/** Flies along corners over the terrain. */
function flyOver(map: GlideMap, corners: readonly Corner[], wind: WindAt, isFound: boolean): Glide {
  const { relief } = map;
  const [x, y] = map.at;
  const metres = metresPerUnit(y);
  const back = (east: number, north: number): Pos => [x + east / metres, y - north / metres];
  const ground = (east: number, north: number): number => relief.at(...back(east, north)) ?? WALL;
  const { steps, lowest, clears, contact, ...flown } = fly(corners, { ...map, wind }, ground, isFound);
  return {
    ...flown,
    isFound,
    ok: clears && !contact,
    path: corners.map(corner => back(...corner)),
    steps: steps.map(step => ({ metres: step.m, z: step.z, ground: step.ground, at: back(step.east, step.north) })),
    lowest: lowest && { height: lowest.height, metres: lowest.m, at: back(lowest.east, lowest.north) },
    contact: contact && { metres: contact.m, at: back(contact.east, contact.north) }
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
  const corners = pathTo(map.reach, j * n + i);
  if (!corners) return { ...flyOver(map, [[0, 0], end], map.wind, false), ok: false };
  const way = corners.length > 1 ? [...corners.slice(0, -1), end] : [[0, 0] as const, end];
  return flyOver(map, way, map.wind, true);
}
/** The same path in other wind: the next hour, or still air. */
export function glideInWind(map: GlideMap, glide: Glide, wind: WindAt): Glide {
  if (wind === map.wind) return glide;
  const { path, isFound } = glide;
  const [x, y] = map.at;
  const metres = metresPerUnit(y);
  const corners = path.map(([a, b]): Corner => [(a - x) * metres, (y - b) * metres]);
  return flyOver(map, corners, wind, isFound);
}

/** The height at the goal: too low, in limits, or with less than 100 m to spare. */
export function arrivalVerdict(glide: Glide | null, goalHeight: number): Known {
  if (!glide?.ok || glide.arrivalHeight < goalHeight) return 'no';
  return glide.arrivalHeight < goalHeight + 100 ? 'care' : 'ok';
}

/** The airspace on the path: the first closed zone, or else the first zone of any kind. Notices do not count. */
export function zoneOnWay<Z extends AirZone>({ steps }: Glide, zones: readonly Z[]): Z | null {
  const isIn = (zone: Z, { z, ground, at }: GlideStep): boolean => {
    const [low, high] = limitsOver(zone, ground);
    return z >= low && z <= high && isUnder(zone, at);
  };
  const first = (some: readonly Z[]): Z | null => {
    for (const step of steps) {
      const zone = some.find(item => isIn(item, step));
      if (zone) return zone;
    }
    return null;
  };
  return first(zones.filter(isClosed)) ?? first(zones.filter(isRestrictive));
}

interface GlideInput {
  /** Least height at the goal, m above the ground. */
  readonly goalHeight: number;
  /** Airspace on the path. Undefined while it is still loading. */
  readonly zone: Pick<AirZone, 'kind'> | null | undefined;
  /** Wind over the ground at the goal, m/s. Null if it is not known. */
  readonly landingWind: number | null;
  /** The call of the launch, or of the air at the start. */
  readonly start: Settled;
}
export function glideCall(
  glide: Glide | null,
  { goalHeight, zone, landingWind, start }: GlideInput,
  limits: Limits
): Settled {
  const height = { no: no('too-low'), care: care('just'), ok: FINE }[arrivalVerdict(glide, goalHeight)];
  /* a wing that arrives higher does not land there */
  const landing = goalHeight < LANDING.above ? landingCheck(landingWind, limits) : FINE;
  return settle([start, zoneCheck(zone), height, landing]);
}
