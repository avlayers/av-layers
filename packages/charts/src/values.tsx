/** The values at a position of a chart, as a line above it (`.values`). What has no room is left out from the end. */
import { probe, UNKNOWN, verdictOf, type Day, type Wind } from '@av/air';
import { NAMES, type Topic } from '@av/sky';
import { chartIcons } from '@av/tokens/icons';
import { artSvg, Svg } from '@av/ui';
import { climbAndMore, nearestAir, type Finding } from './finding.ts';
import { heightText, type LaunchWind, type Reader } from './view.ts';
import { WindValue } from './windvalue.tsx';

interface AirProps {
  readonly reader: Reader;
  readonly day: Day;
  readonly hour: number;
  readonly z: number;
  /** The wind on launch, which is not that of the free air at this height. */
  readonly ground?: LaunchWind | undefined;
  /** Named rather than another feature at the same position. */
  readonly topic?: Topic | undefined;
}
/** The air at an hour and a height: wind, temperature, dew point, and what is there. */
export function AirValues({ reader, day, hour, z, ground, topic }: AirProps) {
  const { format, strain, atLaunch } = reader;
  const air = nearestAir(day, hour);
  const { temp, dew, wind: aloft } = probe(air, z);
  const { wind, gust } = ground ?? { wind: aloft, gust: undefined };
  const { climb, more } = climbAndMore(format, day, hour, z, topic);
  /* no lift has no text, so that unknown lift is told from it */
  const lift = climb ?? (air.hour.lift.climb === null ? UNKNOWN : null);
  const verdictOn = ({ speed }: Wind) => (ground ? atLaunch(speed, ground.gust) : verdictOf(strain(speed)));
  const verdict = wind ? verdictOn(wind) : 'ok';
  const { units, degrees } = format;
  return (
    <>
      <b>
        {heightText(reader, z)} <small>{units.height}</small>
      </b>
      <WindValue format={format} wind={wind} gust={gust} verdict={verdict === 'ok' ? undefined : verdict} />
      {temp !== null && (
        <span>
          <span class="sr-only">Temperature and dew point </span>
          {degrees(temp)}
          {dew !== null && <i>{degrees(dew)}</i>}
        </span>
      )}
      {/* at launch the lift only begins: the climb rate of the hour is above the windgram */}
      {lift && !ground && (
        <span>
          <span class="sr-only">{NAMES.lift} </span>
          <Svg of={artSvg(chartIcons.lift, 'sm')} />
          {lift}
        </span>
      )}
      {more && <More {...more} />}
    </>
  );
}
const More = ({ topic, amount }: Finding) =>
  topic === 'shear' ? (
    <span>
      <span class="sr-only">{NAMES.shear}</span>
      <Svg of={artSvg(chartIcons.shear, 'sm')} />
    </span>
  ) : (
    <em>
      {NAMES[topic]} {amount}
    </em>
  );
