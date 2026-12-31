/** The values at a position of a chart, as a line above it (`.values`). What has no room is left out from the end. */
import type { Format } from '@av/pilot';
import { NO_GUSTS, probe, UNKNOWN, verdictOf, type Day, type Wind } from '@av/air';
import { shapes, WORDS, type Topic } from '@av/sky';
import { minBy } from '@av/air/math';
import { drawing } from '@av/sky/svg';
import { Icon, Svg } from '@av/ui';
import { climbAndMore, type Finding } from './finding.ts';
import { heightText, type LaunchWind, type Reader } from './view.ts';

const ARROW = { width: 20, height: 20, view: [-10, -10, 20, 20] } as const;
interface WindProps {
  readonly format: Format;
  readonly wind: Wind | null;
  /** Null is not known. Most heights have none. */
  readonly gust?: number | null | undefined;
  readonly verdict?: string | undefined;
}
export function WindValue({ format: { units, wind: speed, gust: gustText }, wind, gust, verdict }: WindProps) {
  const gusts = gust === null ? NO_GUSTS : gust !== undefined && `(${gustText(gust)})`;
  return (
    <span data-verdict={verdict}>
      {wind && <Svg of={drawing('wind-sign', ARROW, shapes.arrow(0, 0, wind, 0.8))} />}
      {wind ? speed(wind.speed) : UNKNOWN}
      {wind && gusts && ` ${gusts}`} <small>{units.wind}</small>
    </span>
  );
}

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
  const air = minBy(day.airs, one => Math.abs(one.hour.hour - hour))!;
  const { temp, dew, wind: aloft } = probe(air, z);
  const { wind, gust } = ground ?? { wind: aloft, gust: undefined };
  const { climb, more } = climbAndMore(format, day, hour, z, topic);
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
