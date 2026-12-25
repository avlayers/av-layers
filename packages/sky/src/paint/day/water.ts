/** Water in the air: what falls, fog, and where it freezes. */
import type { Thing } from '../../day/index.ts';
import { INK } from '../../ink.ts';
import { clamp, mix } from '../../math.ts';
import { RULES } from '../../rules.ts';
import { fall, flake, fog, through, type Pt } from '../../shapes/index.ts';
import type { Paper } from './paper.ts';

const FALLING = ['rain', 'sleet', 'snow', 'glaze'] as const;
export function falling({ all, things, start, end, y, floor, small }: Paper): string {
  const stormy = ({ hours }: Thing) =>
    things.some(
      ({ kind, k, hours: own }) =>
        kind === 'storm' && k.some(level => level >= RULES.storm) && own.some(h => hours.includes(h))
    );
  return FALLING.flatMap(kind =>
    all(kind).map(thing => {
      const hardest = thing.k.indexOf(Math.max(...thing.k));
      return fall(start(thing) + 3, end(thing), Math.max(4, y(thing.hi[hardest])) + 4, floor - 1, {
        kind,
        rate: thing.k[hardest],
        melt: thing.fact.melts ? y(Number(thing.fact.melts)) : null,
        light: stormy(thing),
        gap: small ? 6 : 11
      });
    })
  ).join('');
}

export const fogs = ({ all, along, floor, small, id }: Paper): string =>
  all('fog')
    .map((thing, n) => {
      const top = along(thing, thing.hi).map(([x, y]): Pt => [x, Math.min(y, floor - (small ? 5 : 15))]);
      return fog(top, floor + 3, `${id}f${n}`);
    })
    .join('');

/** The height where water freezes, with a flake at its end. */
export function freezing({ airs, small, at, x, y, lo, hi, left, right, floor }: Paper): string {
  const cold = airs.flatMap(({ hour, freeze }) => (freeze === null ? [] : [{ hour, freeze }]));
  const last = cold.findLast(({ freeze }) => freeze < hi - (hi - lo) * 0.04);
  if (small || cold.length < 2 || !last) return '';
  const line = cold.map(({ hour, freeze }): Pt => [at(hour.hour), y(freeze)]);
  const d = through([[left, line[0][1]], ...line, [right, line.at(-1)![1]]]);
  const frozen = cold.filter(({ hour, freeze }) => freeze <= hour.ground + 30).length > airs.length / 2;
  const height = frozen ? y(Math.max(airs[0].hour.ground, lo)) - 12 : clamp(y(last.freeze), 12, floor - 10);
  return `<path d="${d}" fill="none" stroke="${INK.ice}" stroke-width="1.7" stroke-dasharray=".5 5" stroke-linecap="round"/>${flake(Math.min(right - 11, x(last.hour.hour) + 4), height, 6.5)}`;
}

/** Frost inside cloud that is colder than freezing but still wet. */
export function icing({ all, big, x, y, hi, start, end }: Paper): string {
  if (!big) return '';
  const frost = (thing: Thing): string => {
    const places = thing.hours.map(x);
    const nearest = (at: number) =>
      places.reduce((best, place, i) => (Math.abs(place - at) < Math.abs(places[best] - at) ? i : best), 0);
    let out = '';
    for (let at = start(thing) + 13, i = 0; at < end(thing) - 4; at += 27, i++) {
      const hour = nearest(at);
      const low = y(thing.lo[hour]);
      const high = Math.max(4, y(Math.min(hi, thing.hi[hour])));
      if (low - high > 9) out += flake(at, mix(low, high, i % 2 ? 0.7 : 0.35), 5.2, INK.rain, 1.5);
    }
    return out;
  };
  return all('icing').map(frost).join('');
}
