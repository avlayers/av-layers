/** High up: thin cloud, wave, sinking air. */
import { area } from '../../contour.ts';
import { INK } from '../../ink.ts';
import { clamp, mix } from '../../math.ts';
import { RULES as R } from '../../rules.ts';
import { sinking, waves, wisps } from '../../shapes/index.ts';
import type { Paper } from './paper.ts';

export const veil = ({ all, start, end, small }: Paper): string =>
  all('veil')
    .map(thing => wisps(start(thing), end(thing), small ? 3 : 6, small ? 10 : 22, clamp(Math.max(...thing.k))))
    .join('');

const ROWS = 21;
/** Where the air rises in waves, as one area. */
function waveArea({ airs, lo, hi, y, at }: Paper): string {
  const height = (row: number) => mix(lo, hi, row / (ROWS - 1));
  const strength = (i: number, row: number) => {
    const z = height(row);
    const inside = airs[i].wave.filter(band => z >= band.lo && z <= band.hi);
    /* weaker towards the top and the bottom of the band */
    return Math.max(
      0,
      ...inside.map(band => band.k * Math.min(1, (z - band.lo) / 200 + 0.35, (band.hi - z) / 200 + 0.35))
    );
  };
  return area(
    strength,
    airs.length,
    ROWS,
    i => at(airs[i].hour.hour),
    row => y(height(row)),
    R.waveUp
  );
}
export function wave(paper: Paper): string {
  const { all, hi, id, y, left, right, small } = paper;
  const things = all('wave').filter(({ lo }) => lo.some(z => z < hi));
  const d = things.length ? waveArea(paper) : '';
  if (!d) return '';
  const foot = Math.min(...things.flatMap(({ lo }) => lo));
  const strength = clamp(Math.max(...things.flatMap(({ k }) => k)) / 2.5);
  const lines = small
    ? ''
    : `<g clip-path="url(#${id}w)">${waves(left, right, Math.max(0, y(hi)), y(foot), strength)}</g>`;
  return `<defs><clipPath id="${id}w"><path d="${d}"/></clipPath></defs><path d="${d}" fill="${INK.wave}" fill-opacity=".08"/>${lines}`;
}

/** Sinking air, kept above the lift of its hours. */
export function sink({ airs, all, big, y, hi, start, end }: Paper): string {
  if (!big) return '';
  return all('sink')
    .filter(({ hours }) => hours.length > 1)
    .map(thing => {
      const middle = thing.hours.length >> 1;
      const lifted = airs.flatMap(({ lift, hour }) =>
        lift && thing.hours.includes(hour.hour) ? [lift.top + 120] : []
      );
      const y0 = Math.max(10, y(Math.min(hi, thing.hi[middle])));
      const y1 = y(Math.max(thing.lo[middle], ...lifted));
      if (y1 - y0 <= 24) return '';
      return sinking(start(thing), end(thing), y0, Math.min(y1, y0 + 60), clamp(Math.max(...thing.k) - R.sinkDown));
    })
    .join('');
}
