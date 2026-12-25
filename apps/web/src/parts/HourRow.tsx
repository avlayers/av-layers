/** One day, model or run as a row of hours under a sign. A row nobody can fill stays as a blank spot. */
import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import type { Reading } from '@av/feed';
import type { IconName } from '@av/tokens/icons';
import { Svg } from '@av/ui';
import { barsOf, type Bars } from '../core/bar.ts';
import { blankStrip, strip } from '../paint/strip.ts';
import { EDGE, GUTTER } from '../paint/text.ts';

interface HourRowProps {
  readonly label: ComponentChildren;
  /** What the row is, for a finger that waits and for screen readers. */
  readonly name: string;
  readonly bars: Reading<Bars>;
  readonly w: number;
  readonly h?: number;
  readonly act?: string;
  readonly state?: 'open' | 'dim' | undefined;
  readonly signs?: boolean;
  /** The sign on the blank spot. */
  readonly blank?: IconName;
}
export function HourRow({ label, name, bars, w, h = 26, act, state, signs = false, blank }: HourRowProps) {
  const id = useId();
  const wide = w - GUTTER - EDGE;
  /* a forecast that ends before this day has no hours, but nothing is missing */
  const isBlank = bars.state === 'blank' && bars.why !== 'outside';
  const art = isBlank ? blankStrip(`row-${id}`, wide, h, { icon: blank }) : strip(barsOf(bars), wide, h, { signs });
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
