/** A launch in the list by day: its hours in a strip. */
import { callText, REASONS, type Spot } from '@av/pilot';
import { HOUR_MS } from '@av/sky/math';
import { widthOf } from '@av/sky/svg';
import { Mark, Svg } from '@av/ui';
import { markOf } from '../core/assessment.ts';
import type { Bars } from '../core/bar.ts';
import { hoursThere, msOf } from '../core/clock.ts';
import { textScale } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayHours } from '../core/time.ts';
import { blankStrip, strip } from '../paint/strip.ts';
import { Lift, liftOf } from './Lift.tsx';
import type { Row } from './rows.ts';

/** Width of the mark and of the climb sign, px. */
const MARK = 52;
const LIFT = 20;
const HIGH = 42;
/** The current moment in the strip of a launch, 0 to 1; null if it is another day there. */
function shareOf(spot: Spot, day: number): number | null {
  const [first] = hoursThere(spot, day);
  const share = ((msOf(S.t) - first!) / HOUR_MS + 0.5) / dayHours().length;
  return share >= 0 && share <= 1 ? share : null;
}
interface DayRowProps extends Row {
  /** Null without data. */
  readonly bars: Bars | null;
  readonly w: number;
  readonly day: number;
  /** Without data only the first row has a label. */
  readonly isFirst: boolean;
}
export function DayRow({ spot, assessment, bars, w, day, isFirst }: DayRowProps) {
  const { id, name } = spot;
  const { call } = assessment;
  const wide = w - MARK;
  const tail = liftOf(assessment) === null ? 0 : LIFT;
  const art = bars
    ? strip(bars, wide, HIGH, { top: 17, sky: 17, signs: true, label: widthOf(name, 'md') * textScale(), tail })
    : blankStrip(`board-${id.replace(/\W/g, '')}`, wide, HIGH, { top: 18, isLabelled: isFirst });
  const share = shareOf(spot, day);
  return (
    <button class="board-row" data-act={`open:${id}`} aria-label={`${name}, ${callText(call)}`}>
      <Mark kind={markOf(call)} soft={call.soft} />
      <span class="board-hours" style={{ '--at': `${((share ?? 0) * 100).toFixed(2)}%` }}>
        <b>
          {name}
          {S.words && call.reason && <small> {REASONS[call.reason].name}</small>}
        </b>
        <em>
          <Lift assessment={assessment} size="sm" />
        </em>
        <Svg of={art} />
        {bars && share !== null && <s />}
      </span>
    </button>
  );
}
