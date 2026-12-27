/** A launch in the list by week: its name with seven days below. */
import type { Reading } from '@av/feed';
import { callText } from '@av/pilot';
import { Mark, Svg } from '@av/ui';
import { markOf } from '../core/assessment.ts';
import type { Bars } from '../core/bar.ts';
import { dayLabel } from '../core/clock.ts';
import { DAYS, weekDays } from '../core/time.ts';
import { dayStrip } from '../paint/strip.ts';
import { Climb } from '../parts/Climb.tsx';
import type { Row } from './rows.ts';

const HIGH = 27;
const STYLE = { left: 3, right: 3, bottom: 2.5, top: 6 };
interface SevenDaysProps {
  /** Unique in the list. */
  readonly id: string;
  readonly name: string;
  readonly w: number;
  /** The open day. */
  readonly open: number;
  readonly bars: (day: number) => Reading<Bars>;
  readonly act: (day: number) => string;
}
/** The Tab key stops at the open day only. PageUp and PageDown change it. */
export function SevenDays({ id, name, w, open, bars, act }: SevenDaysProps) {
  const own = (w - 8) / DAYS;
  const pattern = `seven-${id.replace(/\W/g, '')}`;
  return (
    <div class="seven">
      {weekDays(open).map((day, i) => {
        const { art, words } = dayStrip(`${pattern}-${i}`, bars(day), own, HIGH, STYLE);
        return (
          <button
            key={i}
            tabIndex={day === open ? undefined : -1}
            aria-pressed={day === open}
            data-act={act(day)}
            aria-label={`${name}, ${dayLabel(day).long}: ${words}`}
          >
            <Svg of={art} />
          </button>
        );
      })}
    </div>
  );
}
interface WeekRowProps extends Row {
  readonly w: number;
  readonly open: number;
  readonly bars: SevenDaysProps['bars'];
}
export function WeekRow({ spot, assessment, w, open, bars }: WeekRowProps) {
  const { id, name } = spot;
  const { call, facts } = assessment;
  return (
    <div class="board-week">
      <button data-act={`open:${id}`} aria-label={`${name}, ${callText(call)}`}>
        <Mark kind={markOf(call)} size="sm" soft={call.soft} />
        <b>{name}</b>
        <Climb spot={spot} facts={facts} />
      </button>
      <SevenDays id={id} name={name} w={w} open={open} bars={bars} act={day => `cell:${id},${day}`} />
    </div>
  );
}
