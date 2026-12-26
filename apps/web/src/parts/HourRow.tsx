/** The hours of a day, a model or a run as a row. Without data the row is hatched. */
import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import type { Reading } from '@av/feed';
import type { IconName } from '@av/tokens/icons';
import { Svg } from '@av/ui';
import { barsOf, dayVerdictText, type Bars } from '../core/bar.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';
import { blankStrip, strip } from '../paint/strip.ts';

interface HourRowProps {
  readonly label: ComponentChildren;
  /** For a long press, and with the day in words for screen readers. */
  readonly name: string;
  readonly bars: Reading<Bars>;
  readonly w: number;
  readonly h?: number;
  readonly act?: string;
  readonly state?: 'open' | 'dim' | undefined;
  readonly signs?: boolean;
  /** Icon of a row without data. */
  readonly blank?: IconName;
}
export function HourRow({ label, name, bars, w, h = 26, act, state, signs = false, blank }: HourRowProps) {
  const id = useId();
  const wide = w - GUTTER - EDGE;
  /* a model that ends before this day is not a failure, so its row is empty and not hatched */
  const isOver = bars.state === 'blank' && bars.why === 'outside';
  const isBlank = bars.state === 'blank' && !isOver;
  const art = isBlank ? blankStrip(`row-${id}`, wide, h, { icon: blank }) : strip(barsOf(bars), wide, h, { signs });
  const inside = (
    <>
      <span>{label}</span>
      <Svg of={art} />
    </>
  );
  const look = { class: 'hour-row', 'data-state': state, 'data-hold': name };
  const said = isOver ? name : `${name}, ${dayVerdictText(barsOf(bars))}`;
  return act ? (
    <button {...look} data-act={act} aria-label={said}>
      {inside}
    </button>
  ) : (
    <div {...look} role="img" aria-label={said}>
      {inside}
    </div>
  );
}
