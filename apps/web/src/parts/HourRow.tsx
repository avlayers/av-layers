/** The hours of a day, a model or a run as a row, and several of them. Without data a row is hatched. */
import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import type { Reading } from '@av/feed';
import { Svg } from '@av/ui';
import { barsOf, dayVerdictText, type Bars } from '../core/bar.ts';
import { S } from '../core/state.ts';
import { hourOf } from '../core/time.ts';
import { hoursOn } from '../paint/chart.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';
import { blankStrip, strip } from '../paint/strip.ts';

interface HourRowProps {
  readonly label: ComponentChildren;
  /** For a long press, and with the day in words for screen readers. */
  readonly name: string;
  readonly bars: Reading<Bars>;
  readonly w: number;
  readonly act?: string;
  /** The row is one of several to choose from, and whether it is the chosen one. */
  readonly pressed?: boolean;
  readonly isDim?: boolean;
  readonly signs?: boolean;
}
interface HourRowsProps {
  readonly w: number;
  /** A tap selects one of the rows, and not the hour. */
  readonly areButtons?: boolean;
  readonly children: ComponentChildren;
}
/** Rows below each other, with the line of the current time. */
export const HourRows = ({ w, areButtons = false, children }: HourRowsProps) => (
  <div
    class="hour-rows"
    data-slide={`${areButtons ? 'chart-buttons' : 'chart'}:${w}`}
    data-gutter={GUTTER}
    style={{ '--now': `${hoursOn(w).at(hourOf(S.t))}px` }}
  >
    {children}
  </div>
);
const HIGH = 26;
export function HourRow({ label, name, bars, w, act, pressed, isDim, signs = false }: HourRowProps) {
  const id = useId();
  const wide = w - GUTTER - EDGE;
  /* a model without this day is not a failure, so its row is empty and not hatched */
  const isOver = bars.state === 'blank' && bars.why === 'outside';
  const isBlank = bars.state === 'blank' && !isOver;
  const words = isBlank && bars.why === 'offline' ? 'No signal' : dayVerdictText(barsOf(bars));
  const art = isBlank ? blankStrip(`row-${id}`, wide, HIGH, { words }) : strip(barsOf(bars), wide, HIGH, { signs });
  const inside = (
    <>
      <span>{label}</span>
      <Svg of={art} />
    </>
  );
  const look = { class: 'hour-row', 'data-dim': isDim ? '' : undefined, 'data-hold': name };
  const said = isOver ? name : `${name}, ${words}`;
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
