/** Wind barbs at chosen hours and heights, in the colours of their verdicts. */
import type { Day } from '../../day/index.ts';
import type { Place } from '../../hour.ts';
import { windAt, type Air } from '../../read/index.ts';
import { barb } from '../../shapes/index.ts';
import { verdictOf } from '../../strain.ts';
import type { Frame } from './paper.ts';

interface WindMarks {
  readonly hours: readonly number[];
  readonly heights: readonly number[];
  /** Whether nothing else is at a place of the picture, px. */
  readonly hasRoom?: (x: number, y: number) => boolean;
}
type Scales = Pick<Frame, 'x' | 'y' | 'strain'>;
export function paintWind({ airs }: Day, place: Place, { x, y, strain }: Scales, marks: WindMarks): string {
  const { hours, heights, hasRoom = () => true } = marks;
  const mark = ({ hour }: Air, t: number, z: number): string => {
    const wind = windAt(hour, z);
    if (!wind || z < hour.ground - 50 || !hasRoom(x(t), y(z))) return '';
    const verdict = verdictOf(strain(z, wind.speed));
    return barb(x(t), y(z), wind, { halo: true, verdict: verdict !== 'ok' && verdict, south: place.lat < 0 });
  };
  if (!airs.length) return '';
  const away = (air: Air, t: number) => Math.abs(air.hour.hour - t);
  return hours
    .map(t => {
      const air = airs.reduce((best, one) => (away(one, t) < away(best, t) ? one : best));
      return heights.map(z => mark(air, t, z)).join('');
    })
    .join('');
}
