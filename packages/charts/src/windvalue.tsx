/** A wind as a value: its arrow, speed, gusts and unit. */
import { pointName, type Format } from '@av/pilot';
import { NO_GUSTS, UNKNOWN, type Wind } from '@av/air';
import { shapes } from '@av/sky';
import { drawingParts } from '@av/sky/svg';
import { Svg } from '@av/ui';

const ARROW = { width: 20, height: 20, view: [-10, -10, 20, 20] } as const;
interface WindProps {
  readonly format: Format;
  readonly wind: Wind | null;
  /** Null is not known. Most heights have none. */
  readonly gust?: number | null | undefined;
  readonly verdict?: string | undefined;
}
export function WindValue({ format: { units, wind: speed, gust: gustText }, wind, gust, verdict }: WindProps) {
  const gusts = gust === null ? NO_GUSTS : gust !== undefined && `(${gustText(gust)})`;
  return (
    <span data-verdict={verdict}>
      <span class="sr-only">{wind ? `Wind from ${pointName(wind.from)} ` : 'Wind '}</span>
      {wind && <Svg of={drawingParts('wind-sign', ARROW, shapes.arrow(0, 0, wind, 0.8))} />}
      {wind ? speed(wind.speed) : UNKNOWN}
      {wind && gusts && (
        <>
          <span class="sr-only"> gusts</span> {gusts}
        </>
      )}{' '}
      <small>{units.wind}</small>
    </span>
  );
}
