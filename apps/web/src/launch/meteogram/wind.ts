/** Wind on launch and above, and its change along a tow line. */
import { checkOf, isWarning, quantity, type CheckId } from '@av/pilot';
import { RULES, shapes, UNKNOWN } from '@av/sky';
import { rect } from '@av/sky/svg';
import { format } from '../../core/format.ts';
import { limitsNow } from '../../core/limits.ts';
import { barsRow } from './bars.ts';
import { hourBoxes, hourNumbers, middleOf, type Day, type MakeRow } from './row.ts';
import { LINE, NOT_KNOWN, signOf, type Value } from './value.ts';

const speed = (ms: number | null | undefined): string => (ms == null ? UNKNOWN : format().wind(ms));
const heightOf = (metres: number): string => quantity('height', metres, format().units).join(' ');
/** The sign of a warning for the area, which no number of the launch explains; null without one. */
function warningOf({ here }: Day, ids: readonly CheckId[]): Value | null {
  const check = checkOf(here.call, ids);
  return check?.reason && isWarning(check.verdict) && check.value === undefined ? signOf(check.reason) : null;
}
const withGusts = (text: string, below: string): Value => ({ text, below, said: `${text}, gusts ${below}` });
/** Height of the arrows above the bars, px. */
const ARROWS = 16;
const ARROW_SCALE = 0.62;
/** Mean wind and gusts as bars, with the direction above and both speeds below every hour. */
export const windRow: MakeRow = (day, ids) => {
  const { assessments, hours } = day;
  const winds = assessments.map(({ facts }) => facts?.wind ?? null);
  const bars = barsRow(day, {
    high: 86,
    head: ARROWS,
    foot: 2 * LINE,
    icon: 'sock',
    ids,
    name: 'Wind at launch',
    legend: 'Light: gusts. Dotted: gust limit',
    limit: limitsNow().gust,
    windOf: ({ facts }) =>
      facts?.wind ? { mean: facts.wind.speed, gust: Math.max(facts.gust ?? 0, facts.wind.speed) } : null,
    textOf: wind => warningOf(day, ids) ?? withGusts(speed(wind?.mean), speed(day.here.facts?.gust))
  });
  const arrows = (y: number): string =>
    winds.map((wind, i) => (wind ? shapes.arrow(hours.nth(i), y + ARROWS / 2, wind, ARROW_SCALE) : '')).join('');
  const base = bars.high - LINE - 2;
  const means = winds.map(wind => wind && speed(wind.speed));
  const gusts = assessments.map(({ facts }) => (facts?.gust == null ? null : speed(facts.gust)));
  const { value } = bars;
  const numbers = (y: number): string =>
    hourNumbers(day, y + base, means, { value, ids }) +
    hourNumbers(day, y + base + LINE, gusts, { value, ids, isSecond: true });
  return { ...bars, base, draw: y => arrows(y) + bars.draw(y) + numbers(y) };
};
/** Only over flat ground, for a tow line through the lowest air. */
export const shearRow: MakeRow = (day, ids) =>
  day.spot.flat
    ? barsRow(day, {
        high: 38,
        icon: 'shear',
        ids,
        name: `Wind shear, ${heightOf(RULES.towLow)} to ${heightOf(RULES.towHigh)}`,
        legend: 'Dotted: tow limit',
        limit: RULES.towJump,
        windOf: ({ facts }) => (facts?.jump == null ? null : { mean: facts.jump, gust: facts.jump }),
        textOf: jump => ({ text: speed(jump?.mean) })
      })
    : null;
/** The greatest wind above launch of every hour: filled where it is too strong or comes over the ridge from behind, dashed where it is not known. */
export const aboveRow: MakeRow = (day, ids) => {
  const { spot, assessments, here, hours } = day;
  const high = 22;
  const values = assessments.map(({ facts }) => facts?.above ?? null);
  const unknown = (i: number, y: number): string => {
    if (assessments[i]!.call.waiting || values[i] !== null) return '';
    const box = { x: hours.nth(i) - hours.wide / 2 + 2.5, y: y + 3, width: hours.wide - 5, height: high - 6, round: 4 };
    return rect('hour-box unknown', box);
  };
  const { value } = checkOf(here.call, ids) ?? {};
  const known = value === undefined ? here.facts?.above : value;
  const shown = warningOf(day, ids) ?? (known == null ? NOT_KNOWN : { text: speed(known) });
  return {
    high,
    ...(spot.flat ? { icon: 'aloft', name: 'Wind aloft' } : { icon: 'lee', name: 'Wind aloft or lee' }),
    legend: `Maximum up to ${heightOf(RULES.aloft)} AGL`,
    value: shown,
    base: middleOf(high),
    draw: y =>
      hourBoxes(day, ids, y, high) +
      values.map((_, i) => unknown(i, y)).join('') +
      hourNumbers(
        day,
        y + middleOf(high),
        values.map(one => (one === null ? null : speed(one))),
        { value: shown, ids }
      )
  };
};
