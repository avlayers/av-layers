/** Values in the line above a chart (`.values`). */
import { shapes, UNKNOWN, type Wind } from '@av/sky';
import { drawing } from '@av/sky/svg';
import { Svg } from '@av/ui';
import { format } from '../core/format.ts';

const ARROW = { width: 20, height: 20, view: [-10, -10, 20, 20] } as const;
interface WindProps {
  readonly wind: Wind | null;
  readonly gust?: number | null;
  readonly verdict?: string | undefined;
}
export function WindValue({ wind, gust = null, verdict }: WindProps) {
  const { units, wind: speed } = format();
  return (
    <span data-verdict={verdict}>
      {wind && <Svg of={drawing('wind-sign', ARROW, shapes.arrow(0, 0, wind, 0.8))} />}
      {wind ? speed(wind.speed) : UNKNOWN}
      {gust !== null && ` (${speed(gust)})`} <small>{units.wind}</small>
    </span>
  );
}
