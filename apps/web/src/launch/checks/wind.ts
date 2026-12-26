/** Wind on launch, at the landing and above, and its change along a tow line. */
import { valueOf, type Landing } from '@av/feed';
import { checkOf, isWarning, type CheckId } from '@av/pilot';
import { RULES, UNKNOWN } from '@av/sky';
import { rect } from '@av/sky/svg';
import { landingAt, landingWind } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { limitsNow } from '../../core/limits.ts';
import { barsRow } from './bars.ts';
import {
  blankRow,
  dot,
  hourBoxes,
  PASSED,
  signOf,
  NOT_KNOWN,
  type Day,
  type MakeRow,
  type Row,
  type Value
} from './row.ts';

const LIMIT = 'Dotted: your limit';
const speed = (ms: number | null | undefined): string => (ms == null ? UNKNOWN : format().wind(ms));
/** The sign of a warning for the area, which no number of the launch explains; null without one. */
function warningOf({ here }: Day, ids: readonly CheckId[]): Value | null {
  const check = checkOf(here.call, ids);
  return check?.reason && isWarning(check.verdict) && check.value === undefined ? signOf(check.reason) : null;
}
export const windRow: MakeRow = (day, ids) =>
  barsRow(day, {
    high: 46,
    icon: 'sock',
    ids,
    name: 'Wind at launch',
    legend: 'Lighter: gusts. Dotted: gust limit',
    limit: limitsNow().gust,
    windOf: ({ facts }) =>
      facts?.wind ? { mean: facts.wind.speed, gust: Math.max(facts.gust ?? 0, facts.wind.speed) } : null,
    textOf: wind => warningOf(day, ids) ?? { text: speed(wind?.mean), small: speed(day.here.facts?.gust) }
  });
/** Only over flat ground, for a tow line through the lowest air. */
export const shearRow: MakeRow = (day, ids) =>
  day.spot.flat
    ? barsRow(day, {
        high: 38,
        icon: 'shear',
        ids,
        name: `Wind gradient, ${format().up(RULES.towLow)} to ${format().rise(RULES.towHigh)}`,
        legend: 'Dotted: rough on a tow line',
        limit: RULES.towJump,
        windOf: ({ facts }) => (facts?.jump == null ? null : { mean: facts.jump, gust: facts.jump }),
        textOf: jump => ({ text: speed(jump?.mean) })
      })
    : null;
const valleyWind = (day: Day, ids: readonly CheckId[], { name }: Landing): Row =>
  barsRow(day, {
    high: 38,
    icon: 'flag',
    ids,
    name: `Wind at the landing ${name}`,
    legend: LIMIT,
    limit: limitsNow().land,
    windOf(_, hour) {
      const wind = landingWind(day.spot, day.midnight + hour);
      return wind ? { mean: wind.speed, gust: wind.speed } : null;
    },
    textOf: wind => ({ text: speed(wind?.mean) })
  });
/** Flat ground has no valley to land in. */
export const landingRow: MakeRow = (day, ids) => {
  if (day.spot.flat) return null;
  const landing = landingAt(day.spot);
  if (landing.state === 'blank') return blankRow(day, 'flag', 'Wind at the landing');
  const field = valueOf(landing);
  return field && valleyWind(day, ids, field);
};

/** Filled where the wind above launch is too strong or comes over the ridge from behind, dashed where it is not known. */
export const aboveRow: MakeRow = (day, ids) => {
  const { spot, assessments, here, hours } = day;
  const high = 22;
  const open = (i: number, y: number): string => {
    const x = hours.nth(i);
    const verdict = checkOf(assessments[i]!.call, ids)?.verdict;
    if (isWarning(verdict)) return '';
    if (verdict !== 'unknown') return dot(x, y);
    const box = { x: x - hours.wide / 2 + 2.5, y: y + 3, width: hours.wide - 5, height: high - 6, round: 4 };
    return rect('hour-box unknown', box);
  };
  const { verdict, value } = checkOf(here.call, ids) ?? {};
  const known = value === undefined ? NOT_KNOWN : { text: speed(value) };
  return {
    high,
    ...(spot.flat
      ? { icon: 'aloft', name: 'Wind above' }
      : { icon: 'lee', name: 'Wind above, or over the ridge from behind' }),
    value: verdict === 'ok' ? PASSED : (warningOf(day, ids) ?? known),
    draw: y => hourBoxes(day, ids, y, high) + assessments.map((_, i) => open(i, y)).join('')
  };
};
