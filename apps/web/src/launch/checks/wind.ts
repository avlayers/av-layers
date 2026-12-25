/** Wind on launch, at the landing and above, and its change along a tow line. */
import { valueOf, type Landing } from '@av/feed';
import { checkOf, isWarning, type CheckId } from '@av/pilot';
import { RULES } from '@av/sky';
import { rect } from '@av/sky/svg';
import { landingAt, landingWind } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { S } from '../../core/state.ts';
import { HOURS } from '../../core/time.ts';
import { barsRow } from './bars.ts';
import { blankRow, dot, hourBoxes, PASSED, signOf, UNKNOWN, type Day, type Row, type Value } from './row.ts';

const LIMIT = 'Dotted: your limit';
const speed = (metres: number | null | undefined): string => (metres == null ? '?' : format().wind(metres));
/** The sign of a warning for the area, which no number of the launch explains; null without one. */
function warningOf({ here }: Day, ids: readonly CheckId[]): Value | null {
  const check = checkOf(here.call, ids);
  return check?.reason && isWarning(check.verdict) && check.value === undefined ? signOf(check.reason) : null;
}
const WIND: readonly CheckId[] = ['wind', 'gust'];
export const windRow = (day: Day): Row =>
  barsRow(day, {
    high: 46,
    icon: 'sock',
    ids: WIND,
    name: 'Wind on launch',
    legend: `Lighter: gusts. ${LIMIT}`,
    limit: S.limits.gust,
    windOf: ({ facts }) =>
      facts?.wind ? { mean: facts.wind.speed, gust: Math.max(facts.gust ?? 0, facts.wind.speed) } : null,
    textOf: wind => warningOf(day, WIND) ?? { text: speed(wind?.mean), small: speed(day.here.facts?.gust) }
  });
/** Only over flat ground, for a tow line through the lowest air. */
export function shearRow(day: Day): Row | null {
  if (!day.spot.flat) return null;
  return barsRow(day, {
    high: 38,
    icon: 'shear',
    ids: ['shear'],
    name: 'Change of wind between 50 and 300 m',
    legend: 'Dotted: rough on a tow line',
    limit: RULES.towJump,
    windOf: ({ facts }) => (facts?.jump == null ? null : { mean: facts.jump, gust: facts.jump }),
    textOf: jump => ({ text: speed(jump?.mean) })
  });
}
const valleyWind = (day: Day, { name }: Landing): Row =>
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
/** Flat ground has no valley to land in. */
export function landingRow(day: Day): Row | null {
  if (day.spot.flat) return null;
  const landing = landingAt(day.spot);
  if (landing.state === 'blank') return blankRow(day, 'flag', 'Wind at the landing');
  const field = valueOf(landing);
  return field && valleyWind(day, field);
}

const ABOVE: readonly CheckId[] = ['aloft', 'lee'];
/** Filled where the wind above launch is too strong or comes over the ridge from behind, dashed where it is not known. */
export function aboveRow(day: Day): Row {
  const { spot, assessments, here, hours } = day;
  const high = 22;
  const open = (i: number, y: number): string => {
    const x = hours.at(HOURS[i]!);
    const verdict = checkOf(assessments[i]!.call, ABOVE)?.verdict;
    if (isWarning(verdict)) return '';
    if (verdict !== 'unknown') return dot(x, y);
    const box = { x: x - hours.wide / 2 + 2.5, y: y + 3, width: hours.wide - 5, height: high - 6, round: 4 };
    return rect('hour-box unknown', box);
  };
  const { verdict, value } = checkOf(here.call, ABOVE) ?? {};
  const known = value === undefined ? UNKNOWN : { text: speed(value) };
  return {
    high,
    ...(spot.flat
      ? { icon: 'gust', name: 'Wind above' }
      : { icon: 'lee', name: 'Wind above, or over the ridge from behind' }),
    ids: ABOVE,
    value: verdict === 'ok' ? PASSED : (warningOf(day, ABOVE) ?? known),
    draw: y => hourBoxes(day, ABOVE, y, high) + assessments.map((_, i) => open(i, y)).join('')
  };
}
