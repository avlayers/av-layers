/** Wind on launch, at the landing and above, and its change along a tow line. */
import type { Landing } from '@av/feed';
import { checkOf, type CheckId } from '@av/pilot';
import { RULES } from '@av/sky';
import { rect } from '@av/sky/svg';
import { landingWind } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { S } from '../../core/state.ts';
import { HOURS } from '../../core/time.ts';
import { barsRow } from './bars.ts';
import { dot, PASSED, UNKNOWN, verdictAt, type Day, type Row } from './row.ts';

const LIMIT = 'Dotted: your limit';
const speed = (metres: number | null | undefined): string => (metres == null ? '?' : format().wind(metres));
export const launchWind = (day: Day): Row =>
  barsRow(day, {
    high: 46,
    icon: 'sock',
    ids: ['wind', 'gust'],
    name: 'Wind on launch',
    legend: `Lighter: gusts. ${LIMIT}`,
    limit: S.limits.gust,
    windOf: ({ facts }) =>
      facts?.wind ? { mean: facts.wind.speed, gust: Math.max(facts.gust ?? 0, facts.wind.speed) } : null,
    textOf: wind => ({ text: speed(wind?.mean), small: speed(day.here.facts?.gust) })
  });
export const windShear = (day: Day): Row =>
  barsRow(day, {
    high: 38,
    icon: 'shear',
    ids: ['shear'],
    name: 'Change of wind between 50 and 300 m',
    legend: 'Dotted: rough on a tow line',
    limit: RULES.towJump,
    windOf: ({ facts }) => (facts?.jump == null ? null : { mean: facts.jump, gust: facts.jump }),
    textOf: jump => ({ text: speed(jump?.mean) })
  });
export const valleyWind = (day: Day, { name }: Landing): Row =>
  barsRow(day, {
    high: 38,
    icon: 'flag',
    ids: ['land'],
    name: `Wind at the landing ${name}`,
    legend: LIMIT,
    limit: S.limits.land,
    windOf(_, hour) {
      const wind = landingWind(day.spot, day.midnight + hour);
      return wind ? { mean: wind.speed, gust: wind.speed } : null;
    },
    textOf: wind => ({ text: speed(wind?.mean) })
  });

const ABOVE: readonly CheckId[] = ['aloft', 'lee'];
/** Filled where the wind above launch is too strong or comes over the ridge from behind, dashed where it is not known. */
export function windAbove(day: Day): Row {
  const { spot, assessments, here, hours } = day;
  const high = 22;
  const box = (i: number, y: number): string => {
    const x = hours.at(HOURS[i]!);
    const left = x - hours.wide / 2 + 1;
    const verdict = verdictAt(day, i, ABOVE);
    const full = { x: left, y: y + 1, width: hours.wide - 2, height: high - 2, round: 4 };
    if (verdict) return rect('hour-box', full, { verdict });
    if (checkOf(assessments[i]!.call, ABOVE) !== 'unknown') return dot(x, y);
    return rect('hour-box unknown', { x: left + 1.5, y: y + 3, width: hours.wide - 5, height: high - 6, round: 4 });
  };
  const above = here.facts?.above ?? null;
  const known = above === null ? UNKNOWN : { text: speed(above) };
  return {
    high,
    ...(spot.flat
      ? { icon: 'gust', name: 'Wind above' }
      : { icon: 'lee', name: 'Wind above, or over the ridge from behind' }),
    ids: ABOVE,
    value: checkOf(here.call, ABOVE) === 'ok' ? PASSED : known,
    draw: y => assessments.map((_, i) => box(i, y)).join('')
  };
}
