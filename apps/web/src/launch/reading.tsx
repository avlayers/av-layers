/** The line of values above a chart of a launch. */
import type { ComponentChildren, RefObject } from 'preact';
import type { Spot } from '@av/pilot';
import { assess, cursorOver, dayOf, format, hourOf, isWide, S, wholeHour } from '@av/state';
import { AirValues } from '@av/charts';
import { airOfDay } from '../paint/place.ts';
import { readerOf } from '../paint/view.ts';
import { useBeat, useMouse, type Within } from '../parts/hooks.ts';

/** An hour and a height. */
export interface Moment {
  readonly t: number;
  readonly z: number;
}
interface ValuesProps {
  readonly spot: Spot;
  readonly chart: RefObject<HTMLElement>;
  /** What is at a position in the chart. */
  readonly read: (at: Within, chart: HTMLElement) => Moment | null;
  /** Buttons at the end of the line. */
  readonly children?: ComponentChildren;
}
/** The values at the mouse in the chart below, else at the cursor: the current time, and the height of the last touch or of the launch. */
export function ValuesAt({ spot, chart, read, children }: ValuesProps) {
  useBeat();
  const mouse = useMouse(() => chart.current);
  const pointed = mouse && read(mouse, chart.current!);
  const t = wholeHour(pointed?.t ?? S.t);
  const z = pointed?.z ?? cursorOver(spot);
  const { facts } = assess(spot, t);
  const isAtLaunch = z === spot.alt;
  const { clock } = format();
  return (
    <div class="values" inert={!S.page && !isWide()} role="group" aria-label={`Values at ${clock(t)}`}>
      <div>
        {pointed && <span>{clock(t)}</span>}
        <AirValues
          reader={readerOf(spot)}
          day={airOfDay(spot, dayOf(t))}
          hour={hourOf(t)}
          z={z}
          ground={(isAtLaunch && facts) || undefined}
        />
      </div>
      {children}
    </div>
  );
}
