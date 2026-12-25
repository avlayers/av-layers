/** The light behind everything: dawn, dusk and night, and grey under thick cloud. */
import { solarPosition } from '@av/solar';
import { INK } from '../../ink.ts';
import { clamp, f, mix, soft } from '../../math.ts';
import type { Air } from '../../read/index.ts';
import { isStormy } from '../../rules.ts';
import type { Paper } from './paper.ts';

const HOUR_MS = 3_600_000;
type Tone = (hour: number) => readonly [color: string, opacity: number];

/** Night, and the warm light around sunrise and sunset. */
function sunlight({ airs, place }: Paper): Tone {
  const midnight = airs[0].hour.at - airs[0].hour.hour * HOUR_MS;
  return hour => {
    const sun = solarPosition(place.lat, place.lon, midnight + hour * HOUR_MS).elevationDeg;
    if (sun < -3) return [sun < -10 ? INK.nightDeep : INK.nightSoft, 0.34 + 0.36 * soft(-3, -14, sun)];
    return [INK.dawn, sun < 9 ? 0.36 * (1 - soft(-3, 9, sun)) : 0];
  };
}
/** How dark the sky of one hour is. */
function shadeOf({ storm, decks, veil, wet }: Air): number {
  if (isStormy(storm)) return 0.55;
  const thickest = Math.max(0, ...decks.map(({ cover, lo, hi }) => cover * clamp((hi - lo) / 900, 0.25, 1)));
  return clamp(0.42 * thickest + 0.14 * veil + (wet ? 0.15 : 0), 0, 0.5);
}
function gloom({ airs }: Paper): Tone {
  const shades = airs.map(shadeOf);
  return hour => {
    let i = 0;
    while (i < airs.length - 2 && airs[i + 1].hour.hour < hour) i++;
    const next = Math.min(airs.length - 1, i + 1);
    return [INK.gloom, mix(shades[i], shades[next], soft(airs[i].hour.hour, airs[next].hour.hour, hour))];
  };
}

export function light(paper: Paper): string {
  const { id, left, right, top, floor, from, to, small } = paper;
  const count = small ? 10 : 24;
  const stops = (tone: Tone): string =>
    Array.from({ length: count + 1 }, (_, i) => {
      const [color, opacity] = tone(mix(from, to, i / count));
      return `<stop offset="${f((i / count) * 100)}%" stop-color="${color}" stop-opacity="${f(opacity * 100)}%"/>`;
    }).join('');
  const wash = (name: string, tone: Tone): string =>
    `<linearGradient id="${id}${name}" gradientUnits="userSpaceOnUse" x1="${f(left)}" x2="${f(right)}" y1="0" y2="0">${stops(tone)}</linearGradient>`;
  const sheet = (name: string): string =>
    `<rect x="${f(left)}" y="${top}" width="${f(right - left)}" height="${f(floor + 8)}" fill="url(#${id}${name})"/>`;
  return `<defs>${wash('a', sunlight(paper))}${wash('b', gloom(paper))}</defs>${sheet('a')}${sheet('b')}`;
}
