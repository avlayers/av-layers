/**
 * The page of measured wind of a launch: the nearest station now, its day compared with the forecast, and other stations. For a past day it
 * shows the reading of the current hour.
 */
import { signed, type Observation, type Spot } from '@av/pilot';
import type { Fresh } from '@av/sky';
import { minBy } from '@av/sky/math';
import { Blank, Icon, Svg } from '@av/ui';
import { nowT } from '../core/clock.ts';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { debriefChart, meanDifference, readingsOn, type TimedReading } from './debrief.ts';
import { streamerSvg } from './marks.ts';
import { ageText, freshOf, isOver, minutesOld, nearest, REACH, type Near } from './stations.ts';

const NoStation = () => (
  <div class="no-station" role="img" aria-label={`No station within ${format().distance(REACH)}`}>
    <Icon id="live" size="xl" />
    <Icon id="close" bold />
  </div>
);
/** Wind and gusts, or a dash without a recent reading. */
function Speeds({ seen, fresh }: { readonly seen: Observation | null; readonly fresh: Fresh }) {
  const { wind } = format();
  if (!seen || seen.speed === null || fresh === 'stale')
    return (
      <>
        –<small />
      </>
    );
  return (
    <>
      {wind(seen.speed)}
      <small>{seen.gust === null ? '' : wind(seen.gust)}</small>
    </>
  );
}
/** A smaller difference counts as accurate, in the unit of the pilot. */
const ACCURATE = 2;
/** The mean difference between the measured wind and the forecast of the day. */
function Difference({ off }: { readonly off: number }) {
  const { units, wind } = format();
  const much = Math.round(Number(wind(Math.abs(off))));
  if (much < ACCURATE)
    return (
      <span class="difference" role="img" aria-label="As forecast">
        <Icon id="check" bold />
      </span>
    );
  const [icon, way] = off > 0 ? (['up', 'stronger'] as const) : (['down', 'weaker'] as const);
  return (
    <span
      class="difference"
      role="img"
      aria-label={`${much} ${units.wind} ${way} than forecast`}
      data-more={off > 0 ? '' : undefined}
    >
      <Icon id={icon} size="sm" bold />
      <b>{much}</b>
    </span>
  );
}

/** The reading of a past day within an hour of the current time. */
function measuredThen(past: readonly TimedReading[]): TimedReading | null {
  const seen = minBy(past, ({ t }) => Math.abs(t - S.t));
  return seen && Math.abs(seen.t - S.t) <= 1 ? seen : null;
}
/** A smaller difference in height from the launch is not shown, m. */
const LEVEL = 40;
const BIG = { w: 74, h: 52, size: 1.25, wind: 11, gust: 15 };
interface BestProps {
  readonly near: Near;
  /** The readings of a past day. */
  readonly past: readonly TimedReading[] | null;
  readonly off: number | null;
}
function Best({ near, past, off }: BestProps) {
  const { station, metres, up, now } = near;
  const { clock, distance, rise } = format();
  const seen = past ? measuredThen(past) : now;
  const fresh = past ? 'live' : freshOf(near);
  const isShown = seen !== null && seen.speed !== null && fresh !== 'stale';
  const when = past ? clock(hourOf(S.t)) : ageText(minutesOld(now));
  const height = up !== null && Math.abs(up) > LEVEL ? `  ${signed(up, rise)}` : '';
  return (
    <div class="live-now">
      <Svg of={streamerSvg(seen ?? now, seen ? fresh : 'stale', BIG)} />
      <output data-verdict={isShown && isOver(seen) ? 'no' : undefined}>
        <Speeds seen={seen} fresh={fresh} />
      </output>
      <div>
        <b>{station.name}</b>
        <span>{`${when}  ${distance(metres)}${height}`}</span>
      </div>
      {off !== null && <Difference off={off} />}
    </div>
  );
}
const SMALL = { w: 46, h: 34, size: 1, wind: 7 };
function Other({ near }: { readonly near: Near }) {
  const { station, now, up } = near;
  const fresh = freshOf(near);
  return (
    <button data-act={`station:${station.id}`} aria-label={station.name}>
      <Svg of={streamerSvg(now, fresh, SMALL)} />
      <b>
        <Speeds seen={now} fresh={fresh} />
      </b>
      <span>{station.name}</span>
      <i>{up === null ? '' : signed(up, format().rise)}</i>
      <i>{ageText(minutesOld(now))}</i>
    </button>
  );
}

export function LivePage({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  const stations = nearest(spot);
  if (stations.state !== 'ready') {
    const canRetry = stations.state === 'blank' && stations.why !== 'unserved';
    return <Blank icon="live" label="Measured wind" size="tile" act={canRetry ? 'retry' : undefined} />;
  }
  const [best, ...others] = stations.value;
  if (!best) return <NoStation />;
  const day = dayOf(S.t);
  const today = dayOf(nowT());
  const seen = readingsOn(best.station, day);
  return (
    <>
      {day <= today && <Best near={best} past={day < today ? seen : null} off={meanDifference(best.station, seen)} />}
      <Svg of={debriefChart(spot, w, day, seen)} />
      {day === today && others.length > 0 && (
        <div class="live-rest">
          {others.map(near => (
            <Other key={near.station.id} near={near} />
          ))}
        </div>
      )}
    </>
  );
}
