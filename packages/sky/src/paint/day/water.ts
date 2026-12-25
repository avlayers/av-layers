/** Rain and snow, fog, the freezing level and ice in clouds. */
import type { Feature } from '../../day/index.ts';
import { clamp, mix } from '../../math.ts';
import { isStormy } from '../../rules.ts';
import { fall, flake, fog, through, type Pt } from '../../shapes/index.ts';
import { path } from '../../svg.ts';
import type { Paper } from './paper.ts';

const FALLING = ['rain', 'sleet', 'snow', 'freezing-rain'] as const;
export function falling({ airs, all, start, end, y, floor, small }: Paper): string {
  const isInStorm = ({ hours }: Feature) =>
    airs.some(({ storm, hour }) => isStormy(storm) && hours.includes(hour.hour));
  return FALLING.flatMap(kind =>
    all(kind).map(feature => {
      const hardest = feature.values.indexOf(Math.max(...feature.values));
      return fall(start(feature) + 3, end(feature), Math.max(4, y(feature.hi[hardest])) + 4, floor - 1, {
        kind,
        rate: feature.values[hardest],
        melt: feature.facts.melts ? y(Number(feature.facts.melts)) : null,
        dark: isInStorm(feature),
        gap: small ? 6 : 11
      });
    })
  ).join('');
}

export const fogs = ({ all, along, floor, small, id }: Paper): string =>
  all('fog')
    .map((feature, n) => {
      const top = along(feature, feature.hi).map(([x, y]): Pt => [x, Math.min(y, floor - (small ? 5 : 15))]);
      return fog(top, floor + 3, `${id}f${n}`);
    })
    .join('');

/** The freezing level, with a flake at its end. */
export function freezing({ airs, small, at, x, y, lo, hi, left, right, floor }: Paper): string {
  const cold = airs.flatMap(({ hour, freezingLevel }) =>
    freezingLevel === null ? [] : [{ hour, level: freezingLevel }]
  );
  const last = cold.findLast(({ level }) => level < hi - (hi - lo) * 0.04);
  if (small || cold.length < 2 || !last) return '';
  const line = cold.map(({ hour, level }): Pt => [at(hour.hour), y(level)]);
  const d = through([[left, line[0][1]], ...line, [right, line.at(-1)![1]]]);
  const frozen = cold.filter(({ hour, level }) => level <= hour.ground + 30).length > airs.length / 2;
  const height = frozen ? y(Math.max(airs[0].hour.ground, lo)) - 12 : clamp(y(last.level), 12, floor - 10);
  return path('freezing-level', d) + flake(Math.min(right - 11, x(last.hour.hour) + 4), height, 6.5);
}

/** Flakes in clouds of supercooled water. */
export function icing({ all, big, x, y, hi, start, end }: Paper): string {
  if (!big) return '';
  const frost = (feature: Feature): string => {
    const places = feature.hours.map(x);
    const nearest = (at: number) =>
      places.reduce((best, place, i) => (Math.abs(place - at) < Math.abs(places[best] - at) ? i : best), 0);
    let out = '';
    for (let at = start(feature) + 13, i = 0; at < end(feature) - 4; at += 27, i++) {
      const hour = nearest(at);
      const low = y(feature.lo[hour]);
      const high = Math.max(4, y(Math.min(hi, feature.hi[hour])));
      if (low - high > 9) out += flake(at, mix(low, high, i % 2 ? 0.7 : 0.35), 5.2);
    }
    return out;
  };
  return all('icing').map(frost).join('');
}
