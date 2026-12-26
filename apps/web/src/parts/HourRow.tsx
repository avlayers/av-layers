/** The hours of a day, a model or a run as a row. Without data the row is hatched. */
import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import type { Reading } from '@av/feed';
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
  /** The row is one of several to choose from, and whether it is the chosen one. */
  readonly pressed?: boolean;
  readonly isDim?: boolean;
  readonly signs?: boolean;
}
export function HourRow({ label, name, bars, w, h = 26, act, pressed, isDim, signs = false }: HourRowProps) {
  const id = useId();
  const wide = w - GUTTER - EDGE;
  /* a model that ends before this day is not a failure, so its row is empty and not hatched */
  const isOver = bars.state === 'blank' && bars.why === 'outside';
  const isBlank = bars.state === 'blank' && !isOver;
  const art = isBlank ? blankStrip(`row-${id}`, wide, h) : strip(barsOf(bars), wide, h, { signs });
  const inside = (
    <>
      <span>{label}</span>
      <Svg of={art} />
    </>
  );
  const look = { class: 'hour-row', 'data-dim': isDim ? '' : undefined, 'data-hold': name };
  const said = isOver ? name : `${name}, ${dayVerdictText(barsOf(bars))}`;
  return act ? (
    <button {...look} data-act={act} aria-label={said} aria-pressed={pressed}>
      {inside}
    </button>
  ) : (
    <div {...look} role="img" aria-label={said}>
      {inside}
    </div>
  );
}
