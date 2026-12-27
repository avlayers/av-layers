/** The values at a position of the sky: height, wind, temperature, dew point, and what is there. */
import type { ComponentChildren, RefObject } from 'preact';
import { windVerdict, type Facts, type Spot } from '@av/pilot';
import { probe, verdictOf, WORDS, type Day, type Topic, type Wind } from '@av/sky';
import { minBy } from '@av/sky/math';
import { Icon } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { cursorOver } from '../core/cursor.ts';
import { format, heightText } from '../core/format.ts';
import { limitsNow, strainNow } from '../core/limits.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf, wholeHour } from '../core/time.ts';
import { airOfDay } from '../paint/place.ts';
import { useBeat, useMouse, type Within } from '../parts/hooks.ts';
import { WindValue } from '../parts/Values.tsx';
import { climbAndMore, type Finding } from './finding.ts';

interface AirProps {
  readonly day: Day;
  readonly hour: number;
  readonly z: number;
  /** Null for the examples of the guide. */
  readonly spot: Spot | null;
  /** The wind on launch, which is not that of the free air at this height. */
  readonly ground?: Pick<Facts, 'wind' | 'gust'> | undefined;
  /** Named rather than another feature at the same position. */
  readonly topic?: Topic | undefined;
}
/** The air at an hour and a height, as a line above its picture. What has no room is left out from the end. */
export function AirValues({ day, hour, z, spot, ground, topic }: AirProps) {
  const air = minBy(day.airs, one => Math.abs(one.hour.hour - hour))!;
  const { temp, dew, wind: aloft } = probe(air, z);
  const { wind, gust } = ground ?? { wind: aloft, gust: undefined };
  const { climb, more } = climbAndMore(day, hour, z, topic);
  const verdictOn = ({ speed }: Wind) =>
    ground ? windVerdict(limitsNow(), speed, ground.gust) : verdictOf(strainNow()(speed));
  const verdict = wind ? verdictOn(wind) : 'ok';
  const { units, degrees } = format();
  return (
    <>
      <b>
        {heightText(z, spot)} <small>{units.height}</small>
      </b>
      <WindValue wind={wind} gust={gust} verdict={verdict === 'ok' ? undefined : verdict} />
      {temp !== null && (
        <span>
          <span class="sr-only">Temperature and dew point </span>
          {degrees(temp)}
          {dew !== null && <i>{degrees(dew)}</i>}
        </span>
      )}
      {/* at launch the lift only begins: the climb rate of the hour is above the windgram */}
      {climb && !ground && (
        <span>
          <span class="sr-only">{WORDS.lift.name} </span>
          <Icon id="lift" size="sm" />
          {climb}
        </span>
      )}
      {more && <More {...more} />}
    </>
  );
}
const More = ({ topic, amount }: Finding) =>
  topic === 'shear' ? (
    <span>
      <span class="sr-only">{WORDS.shear.name}</span>
      <Icon id="shear" size="sm" />
    </span>
  ) : (
    <em>
      {WORDS[topic].name} {amount}
    </em>
  );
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
    <div class="values" role="group" aria-label={`Values at ${clock(t)}`}>
      <div>
        {pointed && <span>{clock(t)}</span>}
        <AirValues
          day={airOfDay(spot, dayOf(t))}
          hour={hourOf(t)}
          z={z}
          spot={spot}
          ground={(isAtLaunch && facts) || undefined}
        />
      </div>
      {children}
    </div>
  );
}
