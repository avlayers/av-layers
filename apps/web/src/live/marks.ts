/** Measured wind as a mark on cards and on the picture of the launch. */
import type { Observation, Spot } from '@av/pilot';
import { shapes, streamer, type Fresh } from '@av/sky';
import { drawing, group, rect, words } from '@av/sky/svg';
import { format } from '../core/format.ts';
import { ageText, freshOf, isOver, minutesOld, stationAt } from './stations.ts';

/** The strongest wind and gust with room for their full length, m/s. Without a value the gust is left out. */
interface Room {
  readonly wind: number;
  readonly gust?: number;
}
function held(seen: Observation, { wind, gust: most }: Room): Observation {
  const { speed, gust } = seen;
  return {
    ...seen,
    speed: speed === null ? null : Math.min(speed, wind),
    gust: gust === null || most === undefined ? null : Math.min(gust, most)
  };
}
/** Without its direction, which the compass shows. */
const sideways = (seen: Observation): Observation => ({ ...seen, from: seen.from === null ? null : 270 });

interface MarkStyle extends Room {
  readonly w: number;
  readonly h: number;
  readonly size: number;
}
export function streamerSvg(seen: Observation, fresh: Fresh, { w, h, size, ...room }: MarkStyle): string {
  const sheet = { width: w, height: h, view: [-w / 2, -h / 2, w, h] } as const;
  return drawing('', sheet, streamer(0, 0, held(seen, room), fresh, { over: isOver(seen), size }));
}
/** For lists. */
export function chipSvg(seen: Observation, fresh: Fresh): string {
  const mark = streamer(-6, 0, sideways(held(seen, { wind: 1.7 })), fresh, { over: isOver(seen), size: 0.8 });
  return drawing('', { width: 34, height: 18, view: [-13, -9, 34, 18] }, mark);
}
/** The measured wind near a launch, in the lower right corner of its picture. */
export function liveTag(spot: Spot, w: number, h: number): string {
  const near = stationAt(spot);
  if (!near) return '';
  const { now } = near;
  const { wind } = format();
  const mean = wind(now.speed);
  const gust = now.gust === null ? '' : wind(now.gust);
  const age = ageText(minutesOld(now));
  const over = isOver(now);
  const speedWide = shapes.widthOf(mean, 'base') + (gust ? 3 + shapes.widthOf(gust, 'xs') : 0);
  const wide = 38 + speedWide + 6 + shapes.widthOf(age, 'xs') + 9;
  const [x, y] = [w - wide - 8, h - 30];
  const look = { size: 'base', verdict: over ? 'no' : null } as const;
  const art =
    rect('live-tag', { x, y, width: wide, height: 23, round: 11.5 }) +
    streamer(x + 15, y + 11.5, sideways(held(now, { wind: 1.95 })), freshOf(near), { over, size: 0.92 }) +
    words('live-speed', x + 38, y + 16.5, mean, look, gust) +
    words('label', x + 38 + speedWide + 6, y + 16.5, age, { size: 'xs' });
  return group('', art);
}
