/**
 * The measured page of a launch: now, the day so far against the forecast, and who else is measuring. On a day gone by it is the debrief:
 * what was measured at the hour on the screen, and how the whole day ran.
 */
import { signed, type Observation, type Spot } from '@av/pilot';
import type { Fresh } from '@av/sky';
import { leastBy } from '@av/sky/math';
import { Blank, Icon, Svg } from '@av/ui';
import { S } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { nowT, U } from '../core/world.ts';
import { debriefChart, ranAt, seenOn, type Timed } from './debrief.ts';
import { streamerSvg } from './marks.ts';
import { ageText, freshOf, isOver, minutesOld, nearest, type Near } from './stations.ts';

const Nobody = () => (
  <div class="nobody" role="img" aria-label="No station measures wind within 15 km">
    <Icon id="live" size={30} />
    <Icon id="close" size={20} weight={2.6} />
  </div>
);
/** Mean and gust; a dash for a reading that is too old or not there. */
function Speeds({ seen, fresh }: { readonly seen: Observation | null; readonly fresh: Fresh }) {
  const { wind } = U();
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
/** Less than this is what was forecast, in the pilot's unit. */
const AS_SAID = 2;
/** How the day runs against the forecast. */
function Ran({ off }: { readonly off: number }) {
  const { units, wind } = U();
  const much = Math.round(Number(wind(Math.abs(off))));
  if (much < AS_SAID)
    return (
      <span class="ran" role="img" aria-label="Running as forecast">
        <Icon id="check" size={20} weight={3} />
      </span>
    );
  const [icon, way] = off > 0 ? (['up', 'stronger'] as const) : (['down', 'weaker'] as const);
  return (
    <span
      class="ran"
      role="img"
      aria-label={`${much} ${units.wind} ${way} than forecast`}
      data-ran={off > 0 ? 'more' : 'less'}
    >
      <Icon id={icon} size={18} weight={3} />
      <b>{much}</b>
    </span>
  );
}

/** On a day gone by: what was measured within an hour of the one on the screen. */
function measuredThen(past: readonly Timed[]): Timed | null {
  const seen = leastBy(past, ({ t }) => Math.abs(t - S.t));
  return seen && Math.abs(seen.t - S.t) <= 1 ? seen : null;
}
/** A station at about the height of the launch does not say so, m. */
const LEVEL = 40;
const BIG = { w: 74, h: 52, size: 1.25, wind: 11, gust: 15 };
interface BestProps {
  readonly near: Near;
  /** The day's readings, when that day is over. */
  readonly past: readonly Timed[] | null;
  readonly off: number | null;
}
/** The station that speaks for the launch. */
function Best({ near, past, off }: BestProps) {
  const { station, metres, up, now } = near;
  const { clock, distance, rise } = U();
  const seen = past ? measuredThen(past) : now;
  const fresh = past ? 'live' : freshOf(near);
  const isShown = seen !== null && seen.speed !== null && fresh !== 'stale';
  const when = past ? clock(hourOf(S.t)) : ageText(minutesOld(now));
  const height = up !== null && Math.abs(up) > LEVEL ? `  ${signed(up, rise)}` : '';
  return (
    <div class="live-now">
      <Svg of={streamerSvg(seen ?? now, seen ? fresh : 'stale', BIG)} />
      <output data-over={isShown && isOver(seen) ? '' : undefined}>
        <Speeds seen={seen} fresh={fresh} />
      </output>
      <div>
        <b>{station.name}</b>
        <span>{`${when}  ${distance(metres)}${height}`}</span>
      </div>
      {off !== null && <Ran off={off} />}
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
      <i>{up === null ? '' : signed(up, U().rise)}</i>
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
  if (!best) return <Nobody />;
  const day = dayOf(S.t);
  const today = dayOf(nowT());
  const seen = seenOn(best.station, day);
  return (
    <>
      {day <= today && <Best near={best} past={day < today ? seen : null} off={ranAt(best.station, seen)} />}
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
