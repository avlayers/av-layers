import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import type { Reading } from '@av/feed';
import { Svg } from '@av/ui';
import type { IconName } from '@av/tokens/icons';
import { barsOf } from '../core/bars.ts';
import { blankStrip, strip, type Bars } from '../paint/hills.ts';
import { EDGE, GUTTER } from '../paint/text.ts';

interface Row {
  readonly label: ComponentChildren;
  readonly bars: Reading<Bars> | Bars;
  readonly w: number;
  readonly h?: number;
  /** What the row is, for a finger that waits and for screen readers. */
  readonly name: string;
  readonly act?: string;
  readonly state?: 'open' | 'dim' | undefined;
  readonly signs?: boolean;
  readonly blank?: IconName;
}
/** One day, model or run as a row of hours under a sign. A row nobody can fill stays as a blank spot. */
export function HourRow({ label, bars, w, h = 26, name, act, state, signs = false, blank }: Row) {
  const id = useId();
  const answer = Array.isArray(bars) ? ({ state: 'ready', value: bars as Bars } as const) : (bars as Reading<Bars>);
  const wide = w - GUTTER - EDGE;
  const art =
    answer.state === 'blank' && answer.why !== 'outside'
      ? blankStrip(`row-${id}`, wide, h, { icon: blank })
      : strip(barsOf(answer), wide, h, { signs });
  const inside = (
    <>
      <span>{label}</span>
      <Svg of={art} />
    </>
  );
  return act ? (
    <button class="hour-row" data-act={act} data-state={state} data-hold={name} aria-label={name}>
      {inside}
    </button>
  ) : (
    <div class="hour-row" data-state={state} data-hold={name}>
      {inside}
    </div>
  );
}
