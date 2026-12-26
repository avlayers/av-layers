/** Airspace in the 3D view: walls that follow the ground, and floors above it. */
import { bordersOf, valueOf, type Airspace } from '@av/feed';
import { FINE, line, quad, type Corners, type FrameContext } from '@av/map/relief';
import { limitsOver, type Pos } from '@av/pilot';
import { mix } from '@av/sky/math';
import { objects3d } from '@av/tokens';
import { feed } from '../../core/feed.ts';
import { airspaceInks } from '../../map/lines.ts';
import { inked, type SceneObjects } from './shared.ts';

/** The picture of the airspace ends at this height, m above the sea. */
const HIGHEST = 4600;
/** A zone has a visible floor if it starts higher than this, m above the sea. */
const FLOATS = 1000;
/** Length of one piece of a wall, world units. */
const PIECE = 14;
function inksOf({ kind }: Airspace) {
  const { color } = airspaceInks()[kind];
  const { area, edge } = objects3d.airspace;
  return { area: inked({ ...area, color }), edge: inked({ ...edge, color }) };
}
interface Shown extends ReturnType<typeof inksOf> {
  readonly zone: Airspace;
}
/** The lower and the upper end of a wall over a place. */
function endsAt(at: Pos, zone: Airspace, { world }: FrameContext) {
  const land = world.land(...at);
  const [low, high] = limitsOver(zone, land);
  const from = Math.max(low, land);
  const to = Math.min(high, HIGHEST);
  return {
    foot: world.toPoint(...at, from),
    top: world.toPoint(...at, Math.max(from, to)),
    /** Higher ground, or a zone above the picture. */
    isEmpty: from >= to,
    /** The zone continues above the picture. */
    isCut: high > HIGHEST
  };
}
/** One side of a zone in short pieces. */
function wall(flat: Corners, edges: Corners, context: FrameContext, shown: Shown, from: Pos, to: Pos): void {
  const { zone, area, edge } = shown;
  const pieces = Math.max(1, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / PIECE));
  const corners = Array.from({ length: pieces + 1 }, (_, i) => {
    const share = i / pieces;
    return endsAt([mix(from[0], to[0], share), mix(from[1], to[1], share)], zone, context);
  });
  corners.slice(1).forEach((next, i) => {
    const before = corners[i]!;
    if (before.isEmpty && next.isEmpty) return;
    quad(flat, [before.foot, next.foot, before.top, next.top], area);
    line(edges, before.foot, next.foot, edge, context);
    if (!before.isCut) line(edges, before.top, next.top, edge, context);
  });
}
function walls(flat: Corners, edges: Corners, context: FrameContext, shown: Shown): void {
  const [x, y] = context.world.middle;
  const isNear = (at: Pos): boolean => Math.abs(at[0] - x) <= FINE && Math.abs(at[1] - y) <= FINE;
  for (const border of bordersOf(shown.zone).filter(points => points.some(isNear)))
    border.forEach((at, i) => {
      const { foot, top, isEmpty } = endsAt(at, shown.zone, context);
      if (!isEmpty) line(edges, foot, top, shown.edge, context);
      const next = border[i + 1];
      if (next) wall(flat, edges, context, shown, at, next);
    });
}
/** The floor as triangles around the middle of the border. */
function floors(flat: Corners, { world }: FrameContext, { zone, area: { color, opacity } }: Shown): void {
  const { metres, overGround } = zone.floor;
  if (overGround || metres <= FLOATS || metres >= HIGHEST) return;
  for (const ring of zone.rings) {
    const mean = (axis: 0 | 1): number => ring.reduce((sum, at) => sum + at[axis], 0) / ring.length;
    const middle: Pos = [mean(0), mean(1)];
    ring.forEach((at, i) => {
      const next = ring[(i + 1) % ring.length]!;
      for (const corner of [middle, at, next]) flat.push(...world.toPoint(...corner, metres), ...color, opacity);
    });
  }
}
export function airspace({ flat }: SceneObjects, context: FrameContext): void {
  const zones = valueOf(feed().airspace(context.world.box(FINE * 1.4))) ?? [];
  /* edges are drawn over all areas */
  const edges: Corners = [];
  for (const zone of zones) {
    const shown = { zone, ...inksOf(zone) };
    walls(flat, edges, context, shown);
    floors(flat, context, shown);
  }
  for (const value of edges) flat.push(value);
}
