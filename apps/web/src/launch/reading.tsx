/** The values at a position of the sky: height, wind, temperature, dew point, and what is there. */
import type { ComponentChildren } from 'preact';
import { windVerdict, type Facts, type Spot } from '@av/pilot';
import { probe, verdictOf, WORDS, type Day, type Topic } from '@av/sky';
import { minBy } from '@av/sky/math';
import { Icon } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { cursorOver } from '../core/cursor.ts';
import { format, heightText } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf, wholeHour } from '../core/time.ts';
import { airOfDay, strainAt } from '../paint/place.ts';
import { useBeat } from '../parts/hooks.ts';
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
  const { wind, gust = null } = ground ?? { wind: aloft };
  const { climb, more } = climbAndMore(day, hour, z, topic);
  const verdictFor = (speed: number) => (spot ? verdictOf(strainAt(spot)(z, speed)) : windVerdict(limitsNow(), speed));
  const judged = ground && wind ? windVerdict(limitsNow(), wind.speed, gust) : null;
  const verdict = judged ?? (wind ? verdictFor(wind.speed) : 'ok');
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
interface ValuesProps {
  readonly spot: Spot;
  /** Buttons at the end of the line. */
  readonly children?: ComponentChildren;
}
/** The values at the cursor: at the current time, and at the height of the last touch or of the launch. */
export function ValuesAt({ spot, children }: ValuesProps) {
  useBeat();
  const t = wholeHour(S.t);
  const z = cursorOver(spot);
  const { facts } = assess(spot, t);
  const isAtLaunch = z === spot.alt;
  return (
    <div class="values" role="group" aria-label={`Values at ${format().clock(t)}`}>
      <div>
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
