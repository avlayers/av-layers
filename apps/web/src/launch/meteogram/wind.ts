/** Wind on launch and above, and its change along a tow line. */
import { checkOf, directionCheck, isWarning, quantity, type CheckId, type Verdict } from '@av/pilot';
import { RULES, UNKNOWN } from '@av/air';
import { shapes } from '@av/sky';
import { rect } from '@av/sky/svg';
import { format, limitsNow, verdictAtLaunch, type Assessment } from '@av/state';
import { barsRow } from './bars.ts';
import { hourBoxes, hourNumbers, middleOf, verdictAt, type Day, type MakeRow } from './row.ts';
import { LINE, NOT_KNOWN, signOf, type Value } from './value.ts';

const speed = (ms: number | null | undefined): string => (ms == null ? UNKNOWN : format().wind(ms));
const gustText = (ms: number | null | undefined): string => (ms == null ? UNKNOWN : format().gust(ms));
const heightOf = (metres: number): string => quantity('height', metres, format().units).join(' ');
/** The sign of a warning for the area, which no number of the launch explains; null without one. */
function warningOf({ here }: Day, ids: readonly CheckId[]): Value | null {
  const check = checkOf(here.call, ids);
  return check?.reason && isWarning(check.verdict) && check.value === undefined ? signOf(check.reason) : null;
}
const verdictIn = ({ facts }: Assessment): Verdict =>
  facts?.wind ? verdictAtLaunch(facts.wind.speed, facts.gust) : 'unknown';
const withGusts = (text: string, below: string): Value => ({ text, below, said: `${text}, gusts ${below}` });
/** Height of the arrows above the bars, px. */
const ARROWS = 16;
const ARROW_SCALE = 0.62;
/** Mean wind and gusts as bars in the colour of the speeds, with the direction in its own colour above and both speeds below every hour. */
export const windRow: MakeRow = (day, ids) => {
  const { assessments, hours } = day;
  const winds = assessments.map(({ facts }) => facts?.wind ?? null);
  const bars = barsRow(day, {
    high: 86,
    head: ARROWS,
    foot: 2 * LINE,
    icon: 'sock',
    name: 'Wind at launch',
    legend: 'Light: gusts. Dotted: gust limit',
    unit: format().units.wind,
    limit: limitsNow().gust,
    windOf: ({ facts }) =>
      facts?.wind ? { mean: facts.wind.speed, gust: Math.max(facts.gust ?? 0, facts.wind.speed) } : null,
    verdictOf: (_, i) => verdictIn(assessments[i]!),
    textOf: wind => warningOf(day, ids) ?? withGusts(speed(wind?.mean), gustText(day.here.facts?.gust))
  });
  const arrow = (i: number, y: number): string => {
    const wind = winds[i];
    const verdict = directionCheck(assessments[i]!.call)?.verdict;
    return wind ? shapes.arrow(hours.nth(i), y + ARROWS / 2, wind, ARROW_SCALE, { verdict }) : '';
  };
  const arrows = (y: number): string => winds.map((_, i) => arrow(i, y)).join('');
  const base = bars.high - LINE - 2;
  const means = winds.map(wind => wind && speed(wind.speed));
  const gusts = assessments.map(({ facts }) => (facts?.gust == null ? null : gustText(facts.gust)));
  const { value } = bars;
  const numbers = (y: number): string =>
    hourNumbers(day, y + base, means, { value, ids }) +
    hourNumbers(day, y + base + LINE, gusts, { value, ids, isSecond: true });
  /* the sign of a warning for the area has the verdict of its check */
  const verdict = warningOf(day, ids) ? undefined : verdictIn(day.here);
  return { ...bars, base, verdict, draw: y => arrows(y) + bars.draw(y) + numbers(y) };
};
/** Only over flat ground, for a tow line through the lowest air. */
export const shearRow: MakeRow = (day, ids) =>
  day.spot.flat
    ? barsRow(day, {
        high: 38,
        icon: 'shear',
        name: `Wind shear, ${heightOf(RULES.towLow)} to ${heightOf(RULES.towHigh)}`,
        legend: 'Dotted: tow limit',
        limit: RULES.towJump,
        windOf: ({ facts }) => (facts?.jump == null ? null : { mean: facts.jump, gust: facts.jump }),
        verdictOf: (_, i) => verdictAt(day, i, ids),
        textOf: jump => ({ text: speed(jump?.mean) })
      })
    : null;
/** The greatest wind above launch of every hour: filled where it is too strong or comes over the ridge from behind, dashed where it is not known. */
export const aboveRow: MakeRow = (day, ids) => {
  const { assessments, here, hours } = day;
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
    icon: 'aloft',
    name: `Strongest wind up to ${heightOf(RULES.aloft)} AGL`,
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
