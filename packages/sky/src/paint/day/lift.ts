/** Lift: a mountain of rising air, darker where it is stronger, with arrows to count how strong. */
import type { Thing } from '../../day/index.ts';
import { INK } from '../../ink.ts';
import { f, mix, soft } from '../../math.ts';
import { RULES as R } from '../../rules.ts';
import { ladder, LINE, through, type Pt } from '../../shapes/index.ts';
import { liftTone } from '../../tones.ts';
import type { Paper } from './paper.ts';

function mountain({ id, y, at, start, end, floor, hi, small, big }: Paper, thing: Thing): string {
  /* weak lift stays low, so a hill only stands where there is something to climb */
  const tops = thing.hours.map((hour, i): Pt => [
    at(hour),
    y(mix(thing.lo[i], thing.hi[i], soft(0.15, 0.7, thing.k[i])))
  ]);
  const d = through([[start(thing), floor], ...tops, [end(thing), floor]]);
  const rim = small
    ? ''
    : `<path d="${d}" fill="none" stroke="${INK.liftEdge}" stroke-width="1.4" stroke-opacity=".45"/>`;
  const peak = thing.hi.indexOf(Math.max(...thing.hi));
  const beyond =
    big && thing.hi[peak] > hi
      ? `<path d="M${f(at(thing.hours[peak]) - 7)} 12l7 -7 7 7" ${LINE} stroke="${INK.white}" stroke-width="3"/>`
      : '';
  return `<path d="${d}Z" fill="url(#${id}l)" fill-opacity=".93"/>${rim}${beyond}`;
}
export function lift(paper: Paper): string {
  const { airs, all, at, id, left, right } = paper;
  const things = all('lift');
  if (!things.length) return '';
  const stops = airs.map(({ hour }) => {
    const share = (at(hour.hour) - left) / (right - left || 1);
    return `<stop offset="${f(share * 100)}%" stop-color="${liftTone(hour.lift.climb ?? 0)}"/>`;
  });
  const tone = `<defs><linearGradient id="${id}l" gradientUnits="userSpaceOnUse" x1="${f(left)}" x2="${f(right)}" y1="0" y2="0">${stops.join('')}</linearGradient></defs>`;
  return tone + things.map(thing => mountain(paper, thing)).join('');
}

const RUNG = { half: 7, rise: 6, step: 11 };
/** Strength to count: an arrow for every m/s, hung under the top. Broken where wind tears the thermals. */
export function climbs({ airs, all, big, x, y, hourWide, left, right, floor }: Paper): string {
  if (!big) return '';
  const every = Math.max(1, Math.round(56 / hourWide));
  const arrows = (thing: Thing, i: number): string => {
    const climb = thing.k[i];
    const at = x(thing.hours[i]);
    const top = Math.max(16, y(thing.hi[i]) + 19);
    const rungs = Math.min(Math.max(1, Math.round(climb)), Math.floor((floor - top) / RUNG.step) + 1);
    if (climb < R.climbMin || rungs < 1 || at < left + 8 || at > right - 8) return '';
    const torn = airs.find(({ hour }) => hour.hour === thing.hours[i])?.lift?.torn;
    return `<path d="${ladder(at, top, rungs, RUNG, torn)}" ${LINE} stroke="${climb > 2.6 ? INK.white : INK.liftLine}" stroke-width="2.6"${torn ? ' stroke-dasharray="4 4.5"' : ''}/>`;
  };
  let out = '';
  for (const thing of all('lift'))
    for (let i = Math.floor(every / 2); i < thing.hours.length; i += every) out += arrows(thing, i);
  return out;
}
