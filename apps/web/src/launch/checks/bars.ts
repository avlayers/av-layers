/** Wind as bars beside a limit. Gusts are the lighter upper part. */
import { rect } from '@av/sky/svg';
import { HOURS } from '../../core/time.ts';
import type { Look } from '../../core/world.ts';
import { limitLine } from '../../paint/chart.ts';
import { unknownHours, verdictAt, type Day, type Row, type Value } from './row.ts';

interface Blow {
  readonly mean: number;
  /** The same as the mean without gusts. */
  readonly gust: number;
}
interface BarsStyle extends Pick<Row, 'high' | 'icon' | 'ids' | 'name' | 'legend'> {
  readonly limit: number;
  /** The wind of an hour, m/s; null if it is not known. */
  readonly windOf: (look: Look, hour: number) => Blow | null;
  readonly say: (blow: Blow | null) => Value;
}
export function barsRow(day: Day, { limit, windOf, say, ...row }: BarsStyle): Row {
  const { looks, here, w, hours } = day;
  const { high, ids } = row;
  const winds = looks.map((look, i) => windOf(look, HOURS[i]!));
  const most = Math.max(limit * 1.45, ...winds.map(wind => wind?.gust ?? 0));
  const tall = (speed: number): number => (speed / most) * (high - 3);
  const width = hours.wide - 4;
  return {
    ...row,
    value: say(winds[looks.indexOf(here)] ?? null),
    draw(y) {
      const foot = y + high;
      const bars = winds.map((wind, i) => {
        if (!wind) return '';
        const verdict = verdictAt(day, i, ids);
        const bar = (name: string, speed: number): string => {
          const box = {
            x: hours.at(HOURS[i]!) - width / 2,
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
