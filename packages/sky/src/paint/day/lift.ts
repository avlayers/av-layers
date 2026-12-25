/** Lift as a hill: its height is the top of the climbs, its colour and its arrows are their strength. */
import { liftStep } from '@av/tokens';
import type { Thing } from '../../day/index.ts';
import { f, mix, soft } from '../../math.ts';
import { rises } from '../../rules.ts';
import { climbArrows, through, type Pt } from '../../shapes/index.ts';
import { gradient, path, type Stop } from '../../svg.ts';
import type { Paper } from './paper.ts';

function hill({ id, y, at, start, end, floor, hi, small, big }: Paper, thing: Thing): string {
  /* weak lift stays low, so a hill only stands where there is something to climb */
  const tops = thing.hours.map((hour, i): Pt => [
    at(hour),
    y(mix(thing.lo[i], thing.hi[i], soft(0.15, 0.7, thing.k[i])))
  ]);
  const d = through([[start(thing), floor], ...tops, [end(thing), floor]]);
  const peak = thing.hi.indexOf(Math.max(...thing.hi));
  const beyond = big && thing.hi[peak] > hi ? path('beyond', `M${f(at(thing.hours[peak]) - 7)} 12l7 -7 7 7`) : '';
  return path('lift-hill', `${d}Z`, { fill: `${id}l` }) + (small ? '' : path('lift-edge', d)) + beyond;
}
export function lift(paper: Paper): string {
  const { airs, all, at, id, left, right } = paper;
  const things = all('lift');
  if (!things.length) return '';
  const stops = airs.map(({ hour }): Stop => {
    const share = (at(hour.hour) - left) / (right - left || 1);
    return ['lift', share, { lift: liftStep(hour.lift.climb ?? 0) }];
  });
  return gradient(`${id}l`, stops, { x1: left, x2: right }) + things.map(thing => hill(paper, thing)).join('');
}

export function climbs({ airs, all, big, x, y, hourWide, left, right, floor }: Paper): string {
  if (!big) return '';
  const every = Math.max(1, Math.round(56 / hourWide));
  const arrows = (thing: Thing, i: number): string => {
    const climb = thing.k[i];
    const at = x(thing.hours[i]);
    if (!rises(climb) || at < left + 8 || at > right - 8) return '';
    const isTorn = airs.find(({ hour }) => hour.hour === thing.hours[i])?.lift?.torn;
    return climbArrows(at, Math.max(16, y(thing.hi[i]) + 19), floor, climb, isTorn);
  };
  let out = '';
  for (const thing of all('lift'))
    for (let i = Math.floor(every / 2); i < thing.hours.length; i += every) out += arrows(thing, i);
  return out;
}
