/** The open day tapped again: one row for each day, same hours. For panes whose week is not a drawing of its own. */
import { hoursOf } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { DAYS, dayOf } from '../core/time.ts';
import { dayLabel } from '../core/world.ts';
import { HourRow } from '../launch/HourRow.tsx';
import { paneWidth } from './size.ts';

export function WeekRows({ w = paneWidth() }: { readonly w?: number }) {
  return (
    <div class="rows">
      {Array.from({ length: DAYS }, (_, day) => {
        const { short, long, number } = dayLabel(day);
        return (
          <HourRow
            key={day}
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
      })}
    </div>
  );
}
