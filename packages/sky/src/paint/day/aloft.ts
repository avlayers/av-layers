/** High up: cirrus, wave, sinking air. */
import { area } from '../../contour.ts';
import { clamp, mix } from '../../math.ts';
import { RULES as R } from '../../rules.ts';
import { cirrus, sinking, waves } from '../../shapes/index.ts';
import { clipShape, group, path } from '../../svg.ts';
import type { Paper } from './paper.ts';

export const highCloud = ({ all, start, end, small }: Paper): string =>
  all('high-cloud')
    .map(feature =>
      cirrus(start(feature), end(feature), small ? 3 : 6, small ? 10 : 22, clamp(Math.max(...feature.values)))
    )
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
      ...inside.map(band => band.value * Math.min(1, (z - band.lo) / 200 + 0.35, (band.hi - z) / 200 + 0.35))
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
  const features = all('wave').filter(({ lo }) => lo.some(z => z < hi));
  const d = features.length ? waveArea(paper) : '';
  if (!d) return '';
  const shape = path('wave-area', d);
  if (small) return shape;
  const foot = Math.min(...features.flatMap(({ lo }) => lo));
  const strength = clamp(Math.max(...features.flatMap(({ values }) => values)) / 2.5);
  const lines = waves(left, right, Math.max(0, y(hi)), y(foot), strength);
  return shape + clipShape(`${id}w`, path('', d)) + group('', lines, { clip: `${id}w` });
}

/** Sinking air, above the lift of its hours. */
export function sink({ airs, all, big, y, hi, start, end }: Paper): string {
  if (!big) return '';
  return all('sink')
    .filter(({ hours }) => hours.length > 1)
    .map(feature => {
      const middle = feature.hours.length >> 1;
      const lifted = airs.flatMap(({ lift, hour }) =>
        lift && feature.hours.includes(hour.hour) ? [lift.top + 120] : []
      );
      const y0 = Math.max(10, y(Math.min(hi, feature.hi[middle])));
      const y1 = y(Math.max(feature.lo[middle], ...lifted));
      if (y1 - y0 <= 24) return '';
      return sinking(
        start(feature),
        end(feature),
        y0,
        Math.min(y1, y0 + 60),
        clamp(Math.max(...feature.values) - R.sinkDown)
      );
    })
    .join('');
}
