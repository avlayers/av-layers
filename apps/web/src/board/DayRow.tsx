/** A launch in the list by day: its hours in a strip. */
import type { Reading } from '@av/feed';
import { callText, REASONS, type Facts, type Spot } from '@av/pilot';
import { HOUR_MS } from '@av/air/math';
import { widthOf } from '@av/sky/svg';
import { dayHours, format, heightText, hoursThere, isAbove, markOf, msOf, S, type Bars } from '@av/state/view';
import { Mark, Svg } from '@av/ui';
import { textScale } from '../dom/measure.ts';
import { dayStrip } from '../paint/strip.ts';
import { Climb, usable } from '../parts/Climb.tsx';
import { chosenRow, type Row } from './rows.ts';

/** Width of the mark and of the lift, px. */
const MARK = 52;
const LIFT = 76;
const HIGH = 42;
/** The current moment in the strip of a launch, 0 to 1; null if it is another day there. */
function shareOf(spot: Spot, day: number): number | null {
  const [first] = hoursThere(spot, day);
  const share = ((msOf(S.t) - first!) / HOUR_MS + 0.5) / dayHours().length;
  return share >= 0 && share <= 1 ? share : null;
}
/** `Climb` in words after a comma, for a name that hides it. */
const climbWords = (spot: Spot, facts: Facts | null): string =>
  usable(facts)
    ? `${facts.top === null ? '' : `, top of lift ${heightText(facts.top, spot)} ${format().units.height} ${isAbove(spot) ? 'AGL' : 'MSL'}`}, climbs ${format().climbRate(facts.climb)}`
    : '';
interface DayRowProps extends Row {
  readonly bars: Reading<Bars>;
  readonly w: number;
  readonly day: number;
  /** Without data only the first row has a sign. */
  readonly isFirst: boolean;
}
export function DayRow({ spot, assessment, bars, w, day, isFirst }: DayRowProps) {
  const { id, name } = spot;
  const { call, facts } = assessment;
  const wide = w - MARK;
  const why = S.words && call.reason ? ` ${REASONS[call.reason].name}` : '';
  const { art } = dayStrip(`board-${id.replace(/\W/g, '')}`, bars, wide, HIGH, {
    ...{ top: 17, sky: 17, signs: true, tail: LIFT },
    label: widthOf(name + why, 'md') * textScale(),
    blank: { top: 18, hasSign: isFirst }
  });
  const share = shareOf(spot, day);
  return (
    <button
      class="board-row"
      data-open={id === chosenRow() ? '' : undefined}
      data-act={`open:${id}`}
      aria-label={`${name}, ${callText(call)}${climbWords(spot, facts)}`}
    >
      <Mark kind={markOf(call)} soft={call.soft} />
      <span class="board-hours" style={{ '--at': `${((share ?? 0) * 100).toFixed(2)}%` }}>
        <b>
          {name}
          {why && <small>{why}</small>}
        </b>
        <Climb spot={spot} facts={facts} />
        <Svg of={art} />
        {bars.state !== 'blank' && share !== null && <s />}
      </span>
    </button>
  );
}
