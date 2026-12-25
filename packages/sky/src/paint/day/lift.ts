/** Lift as a hill: the height is the top of the lift, the colour and the arrows are the climb rate. */
import { liftBlend } from '@av/tokens';
import type { Feature } from '../../day/index.ts';
import { f, mix, smoothstep } from '../../math.ts';
import { rises } from '../../rules.ts';
import { climbArrows, through, type Pt } from '../../shapes/index.ts';
import { gradient, path, type Stop } from '../../svg.ts';
import type { Paper } from './paper.ts';

function hill({ id, y, at, start, end, floor, hi, small, big }: Paper, feature: Feature): string {
  /* the hill is lower for weak lift */
  const tops = feature.hours.map((hour, i): Pt => [
    at(hour),
    y(mix(feature.lo[i], feature.hi[i], smoothstep(0.15, 0.7, feature.values[i])))
  ]);
  const d = through([[start(feature), floor], ...tops, [end(feature), floor]]);
  const peak = feature.hi.indexOf(Math.max(...feature.hi));
  const beyond = big && feature.hi[peak] > hi ? path('beyond', `M${f(at(feature.hours[peak]) - 7)} 12l7 -7 7 7`) : '';
  return path('lift-hill', `${d}Z`, { fill: `${id}l` }) + (small ? '' : path('lift-edge', d)) + beyond;
}
export function lift(paper: Paper): string {
  const { airs, all, at, id, left, right } = paper;
  const features = all('lift');
  if (!features.length) return '';
  const stops = airs.map(({ hour }): Stop => {
    const share = (at(hour.hour) - left) / (right - left || 1);
    return ['lift', share, liftBlend(hour.lift.climb ?? 0)];
  });
  return gradient(`${id}l`, stops, { x1: left, x2: right }) + features.map(feature => hill(paper, feature)).join('');
}

export function climbs({ airs, all, big, x, y, hourWide, left, right, floor }: Paper): string {
  if (!big) return '';
  const every = Math.max(1, Math.round(56 / hourWide));
  const arrows = (feature: Feature, i: number): string => {
    const climb = feature.values[i];
    const at = x(feature.hours[i]);
    if (!rises(climb) || at < left + 8 || at > right - 8) return '';
    const isTorn = airs.find(({ hour }) => hour.hour === feature.hours[i])?.lift?.torn;
    return climbArrows(at, Math.max(16, y(feature.hi[i]) + 19), floor, climb, isTorn);
  };
  let out = '';
  for (const feature of all('lift'))
    for (let i = Math.floor(every / 2); i < feature.hours.length; i += every) out += arrows(feature, i);
  return out;
}
