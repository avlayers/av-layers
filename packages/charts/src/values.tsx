/** The values at a position of a chart, as a line above it (`.values`). What has no room is left out from the end. */
import { groundAir, probe, UNKNOWN, verdictOf, type Day, type Wind } from '@av/air';
import { NAMES, type Topic } from '@av/sky';
import { chartIcons } from '@av/tokens/icons';
import { artParts, Svg } from '@av/ui';
import { climbAndMore, nearestAir, type Finding } from './finding.ts';
import { writtenWind } from './texts.ts';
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
  const { format, strain, atLaunch, datum } = reader;
  const air = nearestAir(day, hour);
  const free = probe(air, z);
  const { temp, dew: wet } = ground ? groundAir(air.hour, z) : free;
  const dew = temp === null || wet === null ? null : Math.min(temp, wet);
  const { wind, gust } = ground ?? { wind: free.wind, gust: undefined };
  const written = wind && !ground ? writtenWind(format, wind, air.hour) : wind;
  /* the air of the forecast begins at its own ground */
  const { climb, more } = climbAndMore(format, day, hour, ground ? Math.max(z, air.hour.ground) : z, topic);
  /* no lift has no text, so that unknown lift is told from it. At launch the lift only begins: the climb rate of the hour is above the windgram */
  const known = ground ? null : climb;
  const lift = air.hour.lift.climb === null ? UNKNOWN : known;
  const verdictOn = ({ speed }: Wind) => (ground ? atLaunch(speed, ground.gust) : verdictOf(strain(speed)));
  const verdict = wind ? verdictOn(wind) : 'ok';
  const { units, degrees } = format;
  return (
    <>
      <b>
        {heightText(reader, z)} <small>{datum ? `${units.height} ${datum}` : units.height}</small>
      </b>
      <WindValue format={format} wind={written} gust={gust} verdict={verdict === 'ok' ? undefined : verdict} />
      {/* what has no room is left out from the end */}
      {more && <More {...more} />}
      {temp !== null && (
        <span>
          <span class="sr-only">Temperature and dew point </span>
          {degrees(temp)}
          {dew !== null && (
            <>
              <span class="sr-only">, </span>
              <i>{degrees(dew)}</i>
            </>
          )}
        </span>
      )}
      {lift && (
        <span>
          <span class="sr-only">{NAMES.lift} </span>
          <Svg of={artParts(chartIcons.lift, 'sm')} />
          {lift}
        </span>
      )}
    </>
  );
}
/** The findings with a sign instead of their name. */
const SIGNS: Partial<Readonly<Record<Topic, string>>> = {
  shear: chartIcons.shear,
  storm: chartIcons.storm,
  dry: chartIcons.storm
};
const isStorm = (topic: Topic): boolean => topic === 'storm' || topic === 'dry';
function More({ topic, amount }: Finding) {
  const sign = SIGNS[topic];
  return sign ? (
    <span data-verdict={isStorm(topic) ? 'no' : undefined}>
      <span class="sr-only">{NAMES[topic]}</span>
      <Svg of={artParts(sign, 'sm')} />
    </span>
  ) : (
    <em>
      {NAMES[topic]} {amount}
    </em>
  );
}
