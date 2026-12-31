/** Airspace in the 3D view: walls that follow the ground, and floors above it. The zone of the open side view is there also without the others. */
import { bordersOf, valueOf, type Airspace } from '@av/feed';
import { area as fill, FINE, line, quad, type Corners, type FrameContext, type Vec3, type World } from '@av/map/relief';
import { areasOf, limitsOver, type Pos } from '@av/pilot';
import { perObject } from '@av/air/cache';
import { mix } from '@av/air/math';
import { feed, S } from '@av/state';
import { objects3d } from '@av/tokens';
import { airspaceInks } from '../../map/lines.ts';
import { cutNow, zoneIn } from '../../zone/cut.ts';
import { inked, type SceneObjects } from './shared.ts';

/** The picture of the airspace ends at this height, m above the sea. */
const HIGHEST = 4600;
/** A zone has a visible floor if it starts higher than this, m above the sea. */
const FLOATS = 1000;
/** Length of one piece of a wall, world units. */
const PIECE = 14;
/** The zone of the open side view. */
function openZone(): Airspace | null {
  const cut = S.pane === 'zone' ? valueOf(cutNow()) : null;
  return (cut && zoneIn(cut)?.zone) ?? null;
}
function inksOf({ kind }: Airspace, isOpen: boolean) {
  const { color } = airspaceInks()[kind];
  const { area, edge } = objects3d.airspace[isOpen ? 'open' : 'all'];
  return { area: inked({ ...area, color }), edge: inked({ ...edge, color }) };
}

/** The lower and the upper end of a wall over a place. */
function endsAt(at: Pos, zone: Airspace, world: World) {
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
type Edge = readonly [from: Vec3, to: Vec3];
/** What a zone looks like from every side: its areas, and its edges, which are lines and so depend on the camera. */
interface Shape {
  readonly areas: Corners;
  readonly edges: readonly Edge[];
}
type Ends = ReturnType<typeof endsAt>;
/** Along a border segment in short pieces, with the ends of the wall at each. */
const wallAlong = ([from, to]: readonly [Pos, Pos], zone: Airspace, world: World): readonly Ends[] => {
  const pieces = Math.max(1, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / PIECE));
  return Array.from({ length: pieces + 1 }, (_, n) =>
    endsAt([mix(from[0], to[0], n / pieces), mix(from[1], to[1], n / pieces)], zone, world)
  );
};
/** Clips a segment to the square of half-side `FINE` around `mid`. */
function clip(a: Pos, b: Pos, mid: Pos): readonly [Pos, Pos] | null {
  if (a[0] === b[0] && a[1] === b[1]) return null;
  let t0 = 0;
  let t1 = 1;
  for (let k = 0; k < 2; k++) {
    const d = b[k]! - a[k]!;
    const o = mid[k]! - a[k]!;
    if (d === 0) {
      if (!(Math.abs(o) <= FINE)) return null;
    } else {
      const u = (o - FINE) / d;
      const v = (o + FINE) / d;
      t0 = Math.max(t0, d > 0 ? u : v);
      t1 = Math.min(t1, d > 0 ? v : u);
    }
  }
  if (!(t0 < t1)) return null;
  return [
    [mix(a[0], b[0], t0), mix(a[1], b[1], t0)],
    [mix(a[0], b[0], t1), mix(a[1], b[1], t1)]
  ];
}
function shapeOf(zone: Airspace, world: World, isOpen: boolean): Shape {
  const { area } = inksOf(zone, isOpen);
  const areas: Corners = [];
  const edges: Edge[] = [];
  const [x, y] = world.middle;
  for (const border of bordersOf(zone)) {
    const last = border.length - 1;
    let hit = false;
    for (let i = 0; i < last; i++) {
      const part = clip(border[i]!, border[i + 1]!, world.middle);
      if (!part) continue;
      hit = true;
      const wall = wallAlong(part, zone, world);
      wall.forEach((now, j) => {
        const before = wall[j - 1];
        if (!before || (before.isEmpty && now.isEmpty)) return;
        quad(areas, [before.foot, now.foot, before.top, now.top], area);
        edges.push([before.foot, now.foot]);
        if (!before.isCut) edges.push([before.top, now.top]);
      });
    }
    if (!hit) continue;
    const closed = border[0]![0] === border[last]![0] && border[0]![1] === border[last]![1];
    for (const corner of closed ? border.slice(0, last) : border) {
      if (Math.abs(corner[0] - x) > FINE || Math.abs(corner[1] - y) > FINE) continue;
      const { foot, top, isEmpty } = endsAt(corner, zone, world);
      if (!isEmpty) edges.push([foot, top]);
    }
  }
  const { metres, overGround } = zone.floor;
  if (!overGround && metres > FLOATS)
    for (const rings of areasOf(zone)) {
      const inAir = rings.map(ring => ring.map(at => world.toPoint(...at, metres)));
      fill(areas, inAir, area);
    }
  return { areas, edges };
}
interface CachedShape {
  readonly zone: Airspace;
  readonly inks: ReturnType<typeof airspaceInks>;
  readonly isOpen: boolean;
  readonly shape: Shape;
}
const shapesOf = perObject((_world: World) => new Map<string, CachedShape>());
export function airspace({ flat }: SceneObjects, context: FrameContext): void {
  const { world } = context;
  const zones = valueOf(feed().airspace(world.box(FINE * 1.4))) ?? [];
  const open = openZone()?.id;
  const inks = airspaceInks();
  const shapes = shapesOf(world);
  /* edges are drawn over all areas */
  const lines: Corners = [];
  for (const zone of zones) {
    const isOpen = zone.id === open;
    const isOver = !zone.floor.overGround && zone.floor.metres >= HIGHEST;
    if (isOver || !(isOpen || S.map.airspace)) continue;
    const hit = shapes.get(zone.id);
    const shape =
      hit && hit.zone === zone && hit.inks === inks && hit.isOpen === isOpen ? hit.shape : shapeOf(zone, world, isOpen);
    if (!hit || hit.shape !== shape) shapes.set(zone.id, { zone, inks, isOpen, shape });
    const { edge } = inksOf(zone, isOpen);
    for (const value of shape.areas) flat.push(value);
    for (const [from, to] of shape.edges) line(lines, from, to, edge, context);
  }
  for (const value of lines) flat.push(value);
}
