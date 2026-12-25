/** A launch in a list of weeks: its name, and seven little days under it. */
import { sayCall } from '@av/pilot';
import { Mark, Svg } from '@av/ui';
import { sayDay, type Bars } from '../core/bar.ts';
import { DAYS, weekDays } from '../core/time.ts';
import { dayLabel, kindOf } from '../core/world.ts';
import { blankStrip, strip } from '../paint/strip.ts';
import { Lift } from './Lift.tsx';
import { barsFor, type Row } from './rows.ts';

const HIGH = 27;
const STYLE = { left: 3, right: 3, bottom: 2.5, top: 6, thick: 2, line: 1.2 };
/** A week nobody has says so once, on its middle day. */
const MIDDLE = 3;
interface SevenDaysProps {
  /** Tells the rows of one list apart. */
  readonly id: string;
  readonly name: string;
  readonly w: number;
  /** The day on the screen. */
  readonly open: number;
  /** null: nobody has them. */
  readonly bars: (day: number) => Bars | null;
  readonly act: (day: number) => string;
}
/** Seven little days in a row; a tap opens one. */
export function SevenDays({ id, name, w, open, bars, act }: SevenDaysProps) {
  const own = (w - 8) / DAYS;
  const pattern = `seven-${id.replace(/\W/g, '')}`;
  return (
    <div class="seven">
      {weekDays(open).map((day, i) => {
        const hours = bars(day);
        const art = hours
          ? strip(hours, own, HIGH, STYLE)
          : blankStrip(`${pattern}-${i}`, own, HIGH, { sign: i === MIDDLE });
        const said = hours ? sayDay(hours) : 'not known';
        return (
          <button
            key={i}
            aria-pressed={day === open}
            data-act={act(day)}
            aria-label={`${name}, ${dayLabel(day).long}: ${said}`}
          >
            <Svg of={art} />
          </button>
        );
      })}
    </div>
  );
}
interface WeekRowProps extends Omit<Row, 'bars'> {
  readonly w: number;
  readonly open: number;
  readonly isMine: boolean;
}
export function WeekRow({ spot, look, w, open, isMine }: WeekRowProps) {
  const { id, name } = spot;
  const { call } = look;
  return (
    <div class="board-week">
      <button data-act={`open:${id}`} aria-label={`${name}, ${sayCall(call)}`}>
        <Mark kind={kindOf(call)} size={19} soft={call.soft} />
        <b>{name}</b>
        <Lift look={look} size={17} />
      </button>
      <SevenDays
        id={id}
        name={name}
        w={w}
        open={open}
        bars={day => barsFor(spot, day, isMine)}
        act={day => `cell:${id},${day}`}
      />
    </div>
  );
}
