/** Values in the line above a chart (`.values`). */
import { NO_GUSTS, UNKNOWN, type Wind } from '@av/air';
import { shapes } from '@av/sky';
import { drawing } from '@av/sky/svg';
import { format } from '@av/state';
import { Svg } from '@av/ui';

const ARROW = { width: 20, height: 20, view: [-10, -10, 20, 20] } as const;
interface WindProps {
  readonly wind: Wind | null;
  /** Null is not known. Most heights have none. */
  readonly gust?: number | null | undefined;
  readonly verdict?: string | undefined;
}
export function WindValue({ wind, gust, verdict }: WindProps) {
  const { units, wind: speed, gust: gustText } = format();
  const gusts = gust === null ? NO_GUSTS : gust !== undefined && `(${gustText(gust)})`;
  return (
    <span data-verdict={verdict}>
      {wind && <Svg of={drawing('wind-sign', ARROW, shapes.arrow(0, 0, wind, 0.8))} />}
      {wind ? speed(wind.speed) : UNKNOWN}
      {wind && gusts && ` ${gusts}`} <small>{units.wind}</small>
    </span>
  );
}
