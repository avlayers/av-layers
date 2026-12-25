/** Airspace, isobars and lines where winds meet. */
import { bordersOf, valueOf, type Airspace } from '@av/feed';
import { edges, type Room, type Stage } from '@av/map';
import type { Pos } from '@av/pilot';
import { shapes } from '@av/sky';
import { leastBy } from '@av/sky/math';
import { S } from '../core/state.ts';
import { chosen, feed, msOf, viewBox } from '../core/world.ts';
import { FONT } from './font.ts';

type Screen = readonly [x: number, y: number];
interface Shape {
  readonly area: Path2D;
  readonly border: Path2D;
}
const shapesOf = new WeakMap<Airspace, Shape>();
function pathOf(lines: readonly (readonly Pos[])[]): Path2D {
  const path = new Path2D();
  for (const line of lines)
    line.forEach(([x, y], i) => {
      if (i) path.lineTo(x, y);
      else path.moveTo(x, y);
    });
  return path;
}
/** An airspace as something to fill and something to trace, in world units. */
export function shapeOf(zone: Airspace): Shape {
  const held = shapesOf.get(zone);
  if (held) return held;
  const shape = { area: pathOf(zone.rings), border: pathOf(bordersOf(zone)) };
  shapesOf.set(zone, shape);
  return shape;
}
/** A floor below this is near the ground, m. What starts there stands out, a high floor stays in the background. */
const LOW_M = 1000;
const NEAR = { fill: 0.15, line: 1, width: 2.2 };
const HIGH = { fill: 0.05, line: 0.55, width: 1.6 };
export function drawAirspace(stage: Stage): void {
  const zones = S.map.airspace ? (valueOf(feed().airspace(viewBox())) ?? []) : [];
  stage.world('lines', (c, k) => {
    for (const zone of zones) {
      const { ink, dash } = shapes.ZONES[zone.kind];
      const { fill, line, width } = zone.floor.metres < LOW_M ? NEAR : HIGH;
      const { area, border } = shapeOf(zone);
      c.fillStyle = ink;
      c.globalAlpha = fill;
      c.fill(area, 'evenodd');
      c.strokeStyle = ink;
      c.globalAlpha = line;
      c.lineWidth = width / k;
      c.setLineDash(dash ? dash.split(' ').map(length => Number(length) / k) : []);
      c.stroke(border);
    }
  });
}

const linesNow = (id: 'pressure' | 'meeting') => valueOf(feed().lines(id, msOf(S.t), viewBox(), chosen()))?.lines ?? [];
/** Half a number on an isobar, and how far it keeps from the edges and the buttons, px. */
const NUMBER = [18, 9] as const;
const INSET = { left: 34, right: 60, top: 70, bottom: 60 };
/** Numbers stand near this share of the width, one above the other. */
const COLUMN = 0.62;
export function drawPressure(stage: Stage, c: CanvasRenderingContext2D, isDark: boolean, room: Room): void {
  if (!S.map.pressure) return;
  const [right, floor] = edges(stage.size);
  const ink = isDark ? '#dce6f0' : '#33475c';
  const [halfW, halfH] = NUMBER;
  c.font = `700 12.5px ${FONT}`;
  c.textAlign = 'center';
  c.lineJoin = 'round';
  const isFree = ([x, y]: Screen): boolean => {
    const isIn = x > INSET.left && x < right - INSET.right && y > INSET.top && y < floor - INSET.bottom;
    return isIn && room.free([x - halfW, y - halfH, x + halfW, y + halfH]);
  };
  for (const { value, points } of linesNow('pressure')) {
    const line = points.map(([x, y]): Screen => stage.at(x, y));
    c.strokeStyle = ink;
    c.lineWidth = 1.6;
    c.beginPath();
    for (const at of line) c.lineTo(...at);
    c.stroke();
    const spot = leastBy(line.filter(isFree), ([x]) => Math.abs(x - right * COLUMN));
    if (!spot || value === null) continue;
    const [x, y] = spot;
    room.take([x - halfW, y - halfH, x + halfW, y + halfH]);
    c.lineWidth = 5;
    c.strokeStyle = isDark ? '#1b2b3c' : '#eff1ea';
    c.strokeText(String(value), x, y + 4);
    c.fillStyle = ink;
    c.fillText(String(value), x, y + 4);
  }
  c.textAlign = 'left';
}

/** A white line under a coloured one. */
const MEETING = [
  [12, 'rgba(255,255,255,.75)'],
  [7.4, '#b5397f']
] as const;
/** A soft line through points: each is a corner that the line only comes near. */
function trace(c: CanvasRenderingContext2D, line: readonly Screen[]): void {
  c.beginPath();
  line.forEach(([x, y], i) => {
    const before = line[i - 1];
    if (before) c.quadraticCurveTo(...before, (before[0] + x) / 2, (before[1] + y) / 2);
    else c.moveTo(x, y);
  });
  c.lineTo(...line.at(-1)!);
}
export function drawMeeting(stage: Stage, c: CanvasRenderingContext2D): void {
  if (!S.map.meeting) return;
  c.save();
  c.lineCap = 'round';
  c.globalAlpha = 0.85;
  for (const { points } of linesNow('meeting')) {
    if (!points.length) continue;
    trace(
      c,
      points.map(([x, y]) => stage.at(x, y))
    );
    for (const [width, color] of MEETING) {
      c.lineWidth = width;
      c.strokeStyle = color;
      c.stroke();
    }
  }
  c.restore();
}
