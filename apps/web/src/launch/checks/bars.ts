/** Rows of bars against a dotted limit. The lighter upper part is the gust. */
import { warns, type CheckId, type Verdict } from '@av/pilot';
import { f } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { HOURS } from '../../core/time.ts';
import type { Look } from '../../core/world.ts';
import { BAR_STRONG, checkOf, limitLine, sign, verdictFill } from '../../paint/chart.ts';
import { blindHours, numberOf, verdictOf, type Day, type Row } from './row.ts';

/** Colours of the mean under a gust that is over a limit. */
const DEEP: Readonly<Partial<Record<Verdict, string>>> = { no: '#7e1510', care: '#a86c00' };
interface Blow {
  readonly mean: number;
  /** The same as the mean where there is none. */
  readonly gust: number;
}
interface BarsStyle {
  readonly high: number;
  readonly icon: IconName;
  /** The checks that look at this wind. */
  readonly ids: readonly CheckId[];
  readonly name: string;
  readonly limit: number;
  /** The wind of an hour, m/s; null where nobody knows it. */
  readonly windOf: (look: Look, hour: number) => Blow | null;
  /** The number at the orange line, and the smaller one behind it. */
  readonly say: (blow: Blow | null) => readonly [words: string, small?: string];
}
export function barsRow(day: Day, { high, icon, ids, name, limit, windOf, say }: BarsStyle): Row {
  const { looks, now, w, hours } = day;
  const winds = looks.map((look, i) => windOf(look, HOURS[i]!));
  const most = Math.max(limit * 1.45, ...winds.map(wind => wind?.gust ?? 0));
  const tall = (speed: number): number => (speed / most) * (high - 3);
  const wide = hours.wide - 4;
  const bar = (x: number, foot: number, speed: number, fill: string): string =>
    `<rect x="${f(x)}" y="${f(foot - tall(speed))}" width="${f(wide)}" height="${f(tall(speed))}" rx="3" fill="${fill}"/>`;
  return {
    high,
    draw(y) {
      const foot = y + high;
      const bars = winds.map((wind, i) => {
        if (!wind) return '';
        const x = hours.at(HOURS[i]!);
        const verdict = checkOf(looks[i]!.call, ids);
        const { mean, gust } = wind;
        const left = x - wide / 2;
        if (mean === gust) return bar(left, foot, gust, warns(verdict) ? verdictFill(verdict) : BAR_STRONG);
        const deep = (verdict && DEEP[verdict]) ?? BAR_STRONG;
        return bar(left, foot, gust, verdictFill(verdict)) + bar(left, foot, mean, deep);
      });
      const [words, small] = say(winds[now.i] ?? null);
      return {
        art:
          sign(icon, y, high, name, verdictOf(day, ids)) +
          bars.join('') +
          blindHours(day, foot, (_look, i) => winds[i] !== null) +
          limitLine(foot - tall(limit), w),
        number: numberOf(day, y + high / 2, ids, words, small === undefined ? {} : { small })
      };
    }
  };
}
