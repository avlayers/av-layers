/** Lines of the same pressure, with their numbers in a column. */
import { valueOf } from '@av/feed';
import { edges, trace, writeOn, type Room, type Stage } from '@av/map';
import { minBy } from '@av/sky/math';
import type { MapStyle } from '@av/tokens';
import { linesReading } from './fields.ts';

type Screen = readonly [x: number, y: number];
/** Half the size of a number on an isobar, and its distance from the edges and the buttons, px. */
const NUMBER = [18, 9] as const;
const INSET = { left: 34, right: 60, top: 70, bottom: 60 };
/** The numbers are near this share of the width. */
const COLUMN = 0.62;
export function drawPressure(
  stage: Stage,
  c: CanvasRenderingContext2D,
  { isobar, isobarNumber }: MapStyle,
  room: Room
): void {
  const [right, floor] = edges(stage.size);
  const [halfW, halfH] = NUMBER;
  c.textAlign = 'center';
  c.lineJoin = 'round';
  const isFree = ([x, y]: Screen): boolean => {
    const isIn = x > INSET.left && x < right - INSET.right && y > INSET.top && y < floor - INSET.bottom;
    return isIn && room.free([x - halfW, y - halfH, x + halfW, y + halfH]);
  };
  for (const { value, points } of valueOf(linesReading('pressure'))?.lines ?? []) {
    const line = points.map((at): Screen => stage.at(...at));
    c.strokeStyle = isobar.color;
    c.lineWidth = isobar.width;
    c.beginPath();
    trace(c, line);
    c.stroke();
    const spot = minBy(line.filter(isFree), ([x]) => Math.abs(x - right * COLUMN));
    if (!spot || value === null) continue;
    const [x, y] = spot;
    room.take([x - halfW, y - halfH, x + halfW, y + halfH]);
    writeOn(c, isobarNumber, String(value), x, y + 4);
  }
  c.textAlign = 'left';
}
