/** Wind as bars beside a limit. Gusts are the lighter upper part. */
import type { CheckId } from '@av/pilot';
import { rect } from '@av/sky/svg';
import type { Assessment } from '../../core/assessment.ts';
import { dayHours } from '../../core/time.ts';
import { limitLine, windScale } from '../../paint/chart.ts';
import { middleOf, unknownHours, verdictAt, type Day, type Row } from './row.ts';
import type { Value } from './value.ts';

interface Blow {
  readonly mean: number;
  /** The same as the mean without gusts. */
  readonly gust: number;
}
interface BarsStyle extends Pick<Row, 'high' | 'icon' | 'name' | 'legend'> {
  /** The checks that decide the colour. */
  readonly ids: readonly CheckId[];
  readonly limit: number;
  /** The wind of an hour, m/s; null if it is not known. */
  readonly windOf: (assessment: Assessment, hour: number) => Blow | null;
  readonly textOf: (blow: Blow | null) => Value;
  /** Space above the bars for the direction of every hour, and below them for the speed, px. */
  readonly head?: number;
  readonly foot?: number;
}
export function barsRow(day: Day, { limit, windOf, textOf, ids, head = 0, foot: below = 0, ...row }: BarsStyle): Row {
  const { assessments, here, w, hours } = day;
  const { high } = row;
  const winds = assessments.map((assessment, i) => windOf(assessment, dayHours()[i]!));
  const max = windScale(
    limit,
    winds.map(wind => wind?.gust ?? null)
  );
  const tall = (speed: number): number => (speed / max) * (high - head - below - 3);
  const width = hours.wide - 4;
  return {
    ...row,
    value: textOf(winds[assessments.indexOf(here)] ?? null),
    base: middleOf(high),
    draw(y) {
      const foot = y + high - below;
      const bars = winds.map((wind, i) => {
        if (!wind) return '';
        const verdict = verdictAt(day, i, ids);
        const bar = (name: string, speed: number): string => {
          const box = {
            x: hours.nth(i) - width / 2,
            y: foot - tall(speed),
            width,
            height: tall(speed),
            round: 3
          };
          return rect(name, box, { verdict });
        };
        const { mean, gust } = wind;
        return mean === gust ? bar('wind-bar', mean) : bar('gust-bar', gust) + bar('wind-bar below', mean);
      });
      return bars.join('') + unknownHours(day, foot, (_, i) => winds[i] !== null) + limitLine(foot - tall(limit), w);
    }
  };
}
