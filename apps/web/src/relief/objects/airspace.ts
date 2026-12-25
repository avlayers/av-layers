/** Airspace in the 3D view: walls that follow the ground, and floors above it. */
import { bordersOf, valueOf, type Airspace } from '@av/feed';
import { band, FINE, quad, type Color, type Corners, type FrameContext } from '@av/map/relief';
import { limitsOver, type Pos } from '@av/pilot';
import { mix } from '@av/sky/math';
import { drawn } from '@av/tokens';
import { feed } from '../../core/feed.ts';
import { shade, type SceneObjects } from './shared.ts';

/** Walls end at this height, m above the sea. */
const HIGHEST = 4600;
/** A zone has a visible floor if it starts higher than this, m above the sea. */
const FLOATS = 1000;
/** Length of one piece of a wall, world units. */
const PIECE = 14;
/** Opacity of areas and edges. */
const AREA = 0.13;
const EDGE = 0.8;
/** Width of an edge as a share of the distance to it. */
const THIN = 0.0016;
interface Shown {
  readonly zone: Airspace;
  readonly color: Color;
}
/** The lower and the upper end of a wall over a place. */
function endsAt(at: Pos, zone: Airspace, { world }: FrameContext) {
  const land = world.land(...at);
  const [low, high] = limitsOver(zone, land);
  return { foot: world.toPoint(...at, Math.max(low, land)), top: world.toPoint(...at, Math.min(high, HIGHEST)) };
}
/** One side of a zone in short pieces. */
function wall(flat: Corners, edges: Corners, context: FrameContext, { zone, color }: Shown, from: Pos, to: Pos): void {
  const { axes, zoom } = context;
  const thin = zoom * THIN;
  const pieces = Math.max(1, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / PIECE));
  const corners = Array.from({ length: pieces + 1 }, (_, i) => {
    const share = i / pieces;
    return endsAt([mix(from[0], to[0], share), mix(from[1], to[1], share)], zone, context);
  });
  corners.slice(1).forEach((next, i) => {
    const before = corners[i]!;
    quad(flat, before.foot, next.foot, before.top, next.top, color, AREA);
    band(edges, before.foot, next.foot, thin, color, EDGE, axes.z);
    band(edges, before.top, next.top, thin, color, EDGE, axes.z);
  });
}
function walls(flat: Corners, edges: Corners, context: FrameContext, shown: Shown): void {
  const { world, axes, zoom } = context;
  const [x, y] = world.middle;
  const isNear = (at: Pos): boolean => Math.abs(at[0] - x) <= FINE && Math.abs(at[1] - y) <= FINE;
  for (const border of bordersOf(shown.zone).filter(line => line.some(isNear)))
    border.forEach((at, i) => {
      const { foot, top } = endsAt(at, shown.zone, context);
      band(edges, foot, top, zoom * THIN, shown.color, EDGE, axes.z);
      const next = border[i + 1];
      if (next) wall(flat, edges, context, shown, at, next);
    });
}
/** The floor as triangles around the middle of the border. */
function floors(flat: Corners, { world }: FrameContext, { zone, color }: Shown): void {
  const { metres, overGround } = zone.floor;
  if (overGround || metres <= FLOATS) return;
  for (const ring of zone.rings) {
    const mean = (axis: 0 | 1): number => ring.reduce((sum, at) => sum + at[axis], 0) / ring.length;
    const middle: Pos = [mean(0), mean(1)];
    ring.forEach((at, i) => {
      const next = ring[(i + 1) % ring.length]!;
      for (const corner of [middle, at, next]) flat.push(...world.toPoint(...corner, metres), ...color, AREA);
    });
  }
}
export function airspace({ flat }: SceneObjects, context: FrameContext): void {
  const zones = valueOf(feed().airspace(context.world.box(FINE * 1.4))) ?? [];
  /* edges are drawn over all areas */
  const edges: Corners = [];
  for (const zone of zones) {
    const shown = { zone, color: shade(drawn.airspace[zone.kind].color) };
    walls(flat, edges, context, shown);
    floors(flat, context, shown);
  }
  for (const value of edges) flat.push(value);
}
