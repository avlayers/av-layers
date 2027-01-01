/** Glides on the map: the range from a start, and the best path to a goal. */
import { Cache, perObject } from '@av/air/cache';
import { RANK } from '../call/judge.ts';
import { metresPerUnit, type Pos } from '../geo.ts';
import type { Relief } from '../relief.ts';
import { fly, type Corner } from './fly.ts';
import { arrivalVerdict, isLow, type Glide } from './glide.ts';
import {
  isReached,
  pathTo,
  reach,
  STILL_AIR,
  type GlideSetup,
  type Ground,
  type Reach,
  type WindAt
} from './search.ts';
import type { AreaWind } from './wind.ts';

/** Cell size in world units, about 150 m in the Alps, and the number of cells to each side. The cells of a rough search are twice as large. */
const CELL = 2;
const SIDE = 86;
const ROUGH_SCALE = 2;
/** Distance of each off-centre ridge sample along each axis, in cells. */
const RIDGE_OFFSET = 0.35;
/** If a glide leaves the grid, the search is repeated with larger cells, up to four times as far. */
const MAX_SCALE = 4;
/** Unknown ground counts as a wall. */
const WALL = 9999;

/** Where a glide starts, and with what. */
export interface GlideStart extends Omit<GlideSetup, 'wind'> {
  readonly relief: Relief;
  readonly at: Pos;
  /** Null for still air. */
  readonly wind: AreaWind | null;
  /** Fewer and larger cells. */
  readonly isRough: boolean;
}
/** The search from a start. */
export interface GlideMap extends GlideStart {
  readonly reach: Reach;
  /** World units per cell, and cells to each side of the start. */
  readonly cell: number;
  readonly side: number;
  /** The same search with smaller cells, which ended at the edge of its grid. */
  readonly finer: GlideMap | null;
}

/** The last grids: the searches from one start in other winds have the same ones. */
const grids = new Cache<string, Ground>(6);
function groundAround(relief: Relief, [x, y]: Pos, side: number, cell: number): Ground | null {
  return grids.of(
    [x, y, side, cell].join(),
    () => {
      const n = side * 2 + 1;
      const z = new Float32Array(n * n);
      const q = cell * RIDGE_OFFSET;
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
          /* two more samples across the cell find ridges; their mean, because on a slope one of them is always higher */
          const p = relief.at(a + q, b + q) ?? here;
          const r = relief.at(a - q, b - q) ?? here;
          z[k] = Math.max(here, 0.5 * (p + r));
        }
      return { n, cell: metresPerUnit(y) * cell, z };
    },
    [relief]
  );
}
/** How far from a start the largest grid reads the ground, m. */
export const searchRadius = ([, y]: Pos): number => SIDE * CELL * MAX_SCALE * metresPerUnit(y);
/** Whether the range ends at the edge of the ground that is known `radius` m around the start, so that more ground could lengthen it. */
export function reachesPast({ reach: { height }, at, cell, side }: GlideMap, radius: number): boolean {
  const n = side * 2 + 1;
  /* the next cell out is past the edge */
  const inside = radius / metresPerUnit(at[1]) / cell - 1;
  return height.some(
    (h, k) => isReached(h) && Math.max(Math.abs((k % n) - side), Math.abs(Math.floor(k / n) - side)) >= inside
  );
}
/** Whether the range includes a cell at the edge of the grid. */
const reachesEdge = ({ height, ground: { n } }: Reach): boolean =>
  Array.from({ length: n }, (_, i) => [i, (n - 1) * n + i, i * n, i * n + n - 1])
    .flat()
    .some(k => isReached(height[k]!));

/**
 * Whether a goal lies past the ground of the largest search, which the range reaches in some direction: nothing tells if it is in reach. The
 * ground can be known there, because tiles reach past the box. A goal in the outer half of the edge cell counts if its ground is unknown,
 * because its path ends in that cell. Unknown ground inside the grid stays a wall.
 */
export const isPastGround = (map: GlideMap, goal: Pos): boolean => isPastGrid(map, goal) && reachesEdge(map.reach);
function isPastGrid(
  { at: [x, y], cell, side, relief }: Pick<GlideMap, 'at' | 'cell' | 'side' | 'relief'>,
  [gx, gy]: Pos
): boolean {
  const out = Math.max(Math.abs(gx - x), Math.abs(gy - y)) / cell - side;
  return out >= 0.5 || (out > 0 && relief.at(gx, gy) === null);
}

/** The position of a place, m east and north of a start. */
function positionIn([x, y]: Pos): (east: number, north: number) => Pos {
  const metres = metresPerUnit(y);
  return (east, north) => [x + east / metres, y - north / metres];
}
function windFrom(at: Pos, wind: AreaWind | null): WindAt {
  if (!wind) return () => STILL_AIR;
  const back = positionIn(at);
  return (east, north, z) => wind.at(...back(east, north), z);
}
/** Null while the ground is not known. */
export function glideMap(start: GlideStart): GlideMap | null {
  const { relief, at, isRough } = start;
  const side = isRough ? SIDE / ROUGH_SCALE : SIDE;
  const small = isRough ? CELL * ROUGH_SCALE : CELL;
  const setup = { ...start, wind: windFrom(at, start.wind) };
  let finer: GlideMap | null = null;
  for (let wide = 1; ; wide *= 2) {
    const cell = small * wide;
    const ground = groundAround(relief, at, side, cell);
    if (!ground) return null;
    const map: GlideMap = { ...start, reach: reach(ground, setup), cell, side, finer };
    if (wide >= MAX_SCALE || !reachesEdge(map.reach)) return map;
    finer = map;
  }
}

/** Flies along corners over the terrain. `isFound`: they are a path of a search. */
function flyOver(start: GlideStart, corners: readonly Corner[], isFound: boolean): Glide {
  const { relief, at, wind } = start;
  const back = positionIn(at);
  const ground = (east: number, north: number): number => relief.at(...back(east, north)) ?? WALL;
  const { steps, lowest, clears, contact, ...flown } = fly(
    corners,
    { ...start, wind: windFrom(at, wind) },
    ground,
    isFound
  );
  return {
    ...flown,
    isFound,
    ok: flown.stoppedAt === null && clears && !contact,
    path: corners.map(corner => back(...corner)),
    steps: steps.map(({ m, minutes, z, ground: below, east, north }) => ({
      metres: m,
      minutes,
      z,
      ground: below,
      at: back(east, north)
    })),
    lowest: lowest && { height: lowest.height, metres: lowest.m, at: back(lowest.east, lowest.north) },
    contact: contact && { metres: contact.m, at: back(contact.east, contact.north) }
  };
}
/** Flies along positions. */
export function flyAlong(start: GlideStart, path: readonly Pos[], isFound: boolean): Glide {
  const [x, y] = start.at;
  const metres = metresPerUnit(y);
  const corners = path.map(([a, b]): Corner => [(a - x) * metres, (y - b) * metres]);
  return flyOver(start, corners, isFound);
}

/** Shortest glide, m. */
const SHORTEST_M = 10;
/** The path of one search. */
function pathIn(map: GlideMap, goal: Pos): Glide | null {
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
  if (!corners) return { ...flyOver(map, [[0, 0], end], false), ok: false };
  return flyOver(map, corners.length > 1 ? [...corners.slice(0, -1), end] : [[0, 0], end], true);
}
/** Additional height over the ground in a second search, m. */
const MORE_ROOM = 60;
const withMoreRoom = perObject((map: GlideMap) => glideMap({ ...map, room: MORE_ROOM }));
/** The searches of a map, those with small cells first. */
function searchesOf(map: GlideMap | null): readonly GlideMap[] {
  return map ? [...searchesOf(map.finer), map] : [];
}
/** The better one of two glides by its verdict, or else the higher one at the goal. */
function better(a: Glide | null, b: Glide | null, goalHeight: number): Glide | null {
  if (!a || !b) return a ?? b;
  const rankOf = (glide: Glide): number => 2 * RANK[arrivalVerdict(glide, goalHeight)] + Number(!glide.isFound);
  const lead = rankOf(b) - rankOf(a);
  if (lead) return lead > 0 ? a : b;
  return a.arrivalHeight >= b.arrivalHeight ? a : b;
}
const isClear = (glide: Glide): boolean => glide.ok && !isLow(glide);
/** The first path with enough height on the way, or else the best one, which can be `best`. */
function bestOf(searches: readonly GlideMap[], goal: Pos, best: Glide | null = null): Glide | null {
  let own = best;
  for (const search of searches) {
    const glide = pathIn(search, goal);
    if (glide && isClear(glide)) return glide;
    own = better(own, glide, search.goalHeight);
  }
  return own;
}
/**
 * The path of a search to a goal. Null for a goal outside of the grid, or at the start. The ground between two cells can be higher than in
 * them, so searches that keep more height follow if the path is too close to it.
 */
export function glideTo(map: GlideMap, goal: Pos): Glide | null {
  const near = bestOf(searchesOf(map), goal);
  return !near?.isFound || isClear(near) ? near : bestOf(searchesOf(withMoreRoom(map)), goal, near);
}
/**
 * The best path to a goal in a wind. The one in still air is enough if it keeps its height in the wind, so one search serves many hours.
 * Otherwise the better one counts: that path, or one of a search `inWind`.
 */
export function bestGlide(
  calm: GlideMap,
  goal: Pos,
  wind: AreaWind | null,
  inWind: () => GlideMap | null
): Glide | null {
  const near = glideTo(calm, goal);
  if (!wind) return near;
  const own = near && flyAlong({ ...calm, wind }, near.path, near.isFound);
  if (arrivalVerdict(own, calm.goalHeight) === 'ok') return own;
  const map = inWind();
  return better(own, map && glideTo(map, goal), calm.goalHeight);
}
/**
 * Whether the straight line to a goal past the ground of the largest search leaves that ground high enough, in the wind of the start: then,
 * as for a range that reaches its edge, nothing tells if the goal is in reach. One line, so that every hour can ask; a way around that the
 * line cannot fly is not looked for. The grid is that of a fine search: a rough one has the same edge, in cells twice as large.
 */
export function leavesGround(start: GlideStart, goal: Pos): boolean {
  const cell = CELL * MAX_SCALE;
  if (!isPastGrid({ ...start, cell, side: SIDE }, goal)) return false;
  const [[x, y], [gx, gy]] = [start.at, goal];
  /* to the middle of the last cell, whose ground is read */
  const share = ((SIDE - 0.5) * cell) / Math.max(Math.abs(gx - x), Math.abs(gy - y));
  const edge: Pos = [x + (gx - x) * share, y + (gy - y) * share];
  /* the flight goes on through ground it touches */
  const flown = flyAlong(start, [start.at, edge], false);
  return !flown.contact && flown.arrivalHeight >= start.goalHeight;
}
/** Whether the straight line to a goal ends high enough in a wind, over any ground. If not, a way around is worth a search only in another wind. */
export const isInRange = (calm: GlideMap, goal: Pos, wind: AreaWind): boolean =>
  flyAlong({ ...calm, wind }, [calm.at, goal], false).arrivalHeight >= calm.goalHeight;
