/** The open day tapped again: one row for each day, same hours. For panes whose week is not a drawing of its own. */
import { hoursOf } from '../core/bars.ts';
import { paneWidth } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, weekDays } from '../core/time.ts';
import { dayLabel } from '../core/world.ts';
import { HourRow } from '../parts/HourRow.tsx';

function DayRow({ day, w }: { readonly day: number; readonly w: number }) {
  const { short, long, number } = dayLabel(day);
  return (
    <HourRow
      label={
        <>
          {short.slice(0, 1)}
          <b>{number}</b>
        </>
      }
      name={`${long} ${number}`}
      act={`day:${day}`}
      state={day === dayOf(S.t) ? 'open' : undefined}
      bars={hoursOf('main', day)}
      w={w}
    />
  );
}
export const WeekRows = ({ w = paneWidth() }: { readonly w?: number }) => (
  <div class="rows">
    {weekDays(dayOf(S.t)).map(day => (
      <DayRow key={day} day={day} w={w} />
    ))}
  </div>
);
