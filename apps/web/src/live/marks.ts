/** Measured wind as a mark beside other things. */
import type { Observation, Spot } from '@av/pilot';
import { streamer, type Fresh } from '@av/sky';
import { f } from '@av/sky/math';
import { isDark } from '../core/state.ts';
import { U } from '../core/world.ts';
import { INK, PAPER, SOFT } from '../paint/text.ts';
import { ageText, freshOf, isOver, minutesOld, witnessOf } from './stations.ts';

/** The strongest wind and gust there is room for, m/s; without one for gusts they are left out. */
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
/** On its side: which way it streams is on the compass, here only strength and age count. */
const sideways = (seen: Observation): Observation => ({ ...seen, from: seen.from === null ? null : 270 });

interface MarkStyle extends Room {
  readonly w: number;
  readonly h: number;
  readonly size: number;
}
/** The mark as a picture of its own. It is no longer than its room, but as red as the wind is strong. */
export const streamerSvg = (seen: Observation, fresh: Fresh, { w, h, size, ...room }: MarkStyle): string =>
  `<svg viewBox="${-w / 2} ${-h / 2} ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">${streamer(0, 0, held(seen, room), fresh, { over: isOver(seen), size })}</svg>`;

/** In a list: the mark on its side. */
export function chipSvg(seen: Observation, fresh: Fresh): string {
  const mark = streamer(-6, 0, sideways(held(seen, { wind: 1.7 })), fresh, { over: isOver(seen), size: 0.8 });
  return `<svg viewBox="-13 -9 34 18" width="34" height="18" aria-hidden="true">${mark}</svg>`;
}
const LETTER = 9;
const SMALL_LETTER = 7;
/** A small tag on the hill of the launch picture. */
export function liveTag(spot: Spot, w: number, h: number): string {
  const near = witnessOf(spot);
  if (!near) return '';
  const { now } = near;
  const { wind } = U();
  const mean = wind(now.speed);
  const gust = now.gust === null ? '' : wind(now.gust);
  const over = isOver(now);
  const wide = 66 + mean.length * LETTER + gust.length * SMALL_LETTER;
  const x = w - wide - 8;
  const y = h - 30;
  const look = { over, size: 0.92, ...(isDark() ? { ink: INK } : {}) };
  const mark = streamer(x + 15, y + 11.5, sideways(held(now, { wind: 1.95 })), freshOf(near), look);
  const age = ageText(minutesOld(now));
  return (
    `<g><rect x="${f(x)}" y="${f(y)}" width="${f(wide)}" height="23" rx="11.500" fill="${PAPER}" fill-opacity=".96"/>${mark}` +
    `<text x="${f(x + 38)}" y="${f(y + 16.5)}" font-size="15" font-weight="780" fill="${over ? 'var(--wm-no-text)' : INK}">${mean}` +
    `<tspan font-size="12" font-weight="700" dx="3">${gust}</tspan>` +
    `<tspan font-size="11.500" font-weight="640" dx="6" fill="${SOFT}">${age}</tspan></text></g>`
  );
}
