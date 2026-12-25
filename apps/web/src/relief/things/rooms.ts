/** Airspace as rooms: walls that follow the ground, and a floor where they hang in the air. */
import { bordersOf, valueOf, type Airspace } from '@av/feed';
import { band, FINE, quad, type Color, type Corners, type Kit } from '@av/map/relief';
import { roomOver, type Pos } from '@av/pilot';
import { mix } from '@av/sky/math';
import { feed } from '../../core/world.ts';
import { zoneInk } from '../../paint/zones.ts';
import { shade, type Things } from './shared.ts';

/** Rooms end here, whatever goes on above, m. */
const HIGHEST = 4600;
/** A room that starts higher than this over the sea shows its floor, m. */
const FLOATS = 1000;
/** Length of one piece of a wall, units. */
const PIECE = 14;
const GLASS = 0.13;
const EDGE = 0.8;
/** Width of an edge, a share of the distance to it. */
const THIN = 0.0016;
interface Room {
  readonly zone: Airspace;
  readonly color: Color;
}
/** The foot and the top of a wall over a place. */
function endsAt(at: Pos, zone: Airspace, { world }: Kit) {
  const land = world.land(...at);
  const [low, high] = roomOver(zone, land);
  return { foot: world.at(...at, Math.max(low, land)), top: world.at(...at, Math.min(high, HIGHEST)) };
}
/** One side of a room in short pieces. */
function wall(flat: Corners, edges: Corners, kit: Kit, { zone, color }: Room, from: Pos, to: Pos): void {
  const { axes, zoom } = kit;
  const thin = zoom * THIN;
  const pieces = Math.max(1, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / PIECE));
  const corners = Array.from({ length: pieces + 1 }, (_, i) => {
    const share = i / pieces;
    return endsAt([mix(from[0], to[0], share), mix(from[1], to[1], share)], zone, kit);
  });
  corners.slice(1).forEach((next, i) => {
    const before = corners[i]!;
    quad(flat, before.foot, next.foot, before.top, next.top, color, GLASS);
    band(edges, before.foot, next.foot, thin, color, EDGE, axes.z);
    band(edges, before.top, next.top, thin, color, EDGE, axes.z);
  });
}
function walls(flat: Corners, edges: Corners, kit: Kit, room: Room): void {
  const { world, axes, zoom } = kit;
  const [x, y] = world.middle;
  const isNear = (at: Pos): boolean => Math.abs(at[0] - x) <= FINE && Math.abs(at[1] - y) <= FINE;
  for (const border of bordersOf(room.zone).filter(line => line.some(isNear)))
    border.forEach((at, i) => {
      const { foot, top } = endsAt(at, room.zone, kit);
      band(edges, foot, top, zoom * THIN, room.color, EDGE, axes.z);
      const next = border[i + 1];
      if (next) wall(flat, edges, kit, room, at, next);
    });
}
/** Seen from below: a fan of triangles around the middle of the ring. */
function floors(flat: Corners, { world }: Kit, { zone, color }: Room): void {
  const { metres, overGround } = zone.floor;
  if (overGround || metres <= FLOATS) return;
  for (const ring of zone.rings) {
    const mean = (axis: 0 | 1): number => ring.reduce((sum, at) => sum + at[axis], 0) / ring.length;
    const middle: Pos = [mean(0), mean(1)];
    ring.forEach((at, i) => {
      const next = ring[(i + 1) % ring.length]!;
      for (const corner of [middle, at, next]) flat.push(...world.at(...corner, metres), ...color, GLASS);
    });
  }
}
export function rooms({ flat }: Things, kit: Kit): void {
  const zones = valueOf(feed().airspace(kit.world.box(FINE * 1.4))) ?? [];
  /* edges over all the glass */
  const edges: Corners = [];
  for (const zone of zones) {
    const room = { zone, color: shade(zoneInk(zone)) };
    walls(flat, edges, kit, room);
    floors(flat, kit, room);
  }
  for (const value of edges) flat.push(value);
}
