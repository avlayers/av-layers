/** The page for the driver: where and when to pick up the pilot. */
import { valueOf } from '@av/feed';
import { isWarning, latLon, lengthOf, NO_CALL, rainCall, REASONS, type Pos, type Settled } from '@av/pilot';
import { drawing } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { Button, Icon, Svg } from '@av/ui';
import { timeText } from '../core/clock.ts';
import { hourAt, landingAt } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayHours, dayOf, hourOf } from '../core/time.ts';
import { glideNow } from '../glide/model.ts';
import { miniMap } from '../map/mini.ts';
import { PageHead } from '../parts/Head.tsx';
import { directions } from '../places/elsewhere.ts';
import { landsAt, routeNow } from '../route/flight.ts';
import { endName } from './names.ts';
import { linkTo, sendLink } from './send.ts';

interface End {
  readonly at: Pos;
  /** Time of the landing; null if it is not planned. */
  readonly t: number | null;
  /** Where the time is from. */
  readonly source: string;
}
const FORECAST = 'Landing, with forecast wind';
const NO_WIND = 'Landing, without wind';
/** The end of a route. Without a forecast its time is from the mean speed. */
function routeEnd(): End | null {
  const { points, speed } = S.route;
  if (S.pane !== 'route' || points.length < 2) return null;
  const at = points.at(-1)!;
  const flown = routeNow();
  if (!flown) return { at, t: S.t + lengthOf(points) / speed / 3600, source: NO_WIND };
  return { at, t: landsAt(flown), source: flown.stretches.every(({ wind }) => wind) ? FORECAST : NO_WIND };
}
/** Only for a goal that the glide reaches. */
function glideEnd(): End | null {
  const now = S.pane === 'glide' ? glideNow() : null;
  if (!now?.goal || !now.line?.ok) return null;
  const hasWind = !S.glide.still && now.wind !== null;
  return { at: now.goal, t: S.t + now.line.minutes / 60, source: hasWind ? FORECAST : NO_WIND };
}
/** The landing of the open launch, without a time. */
function launchEnd(): End | null {
  const landing = S.site && valueOf(landingAt(S.site));
  return landing ? { at: landing.at, t: null, source: 'Time unknown, wait for a call' } : null;
}
const endNow = (): End | null => routeEnd() ?? glideEnd() ?? launchEnd();

interface Note {
  readonly icon: IconName;
  readonly text: string;
}
/** Weather counts from this long before the landing. Until this long after it, it may end the flight early, h. */
const BEFORE = 3;
const AFTER = 1.5;
interface HourOfRain extends Settled {
  readonly hour: number;
}
function hoursAt(at: Pos, midnight: number): readonly HourOfRain[] {
  return dayHours().map(hour => {
    const air = hourAt(latLon(at), midnight + hour);
    return { hour, ...(air ? rainCall(air) : NO_CALL) };
  });
}
const isWet = ({ verdict }: HourOfRain): boolean => isWarning(verdict);
/** Rain or storms at the landing on that day; null if the forecast is incomplete. */
function weatherNote(at: Pos, t: number): Note | null {
  const midnight = dayOf(t) * 24;
  const day = hoursAt(at, midnight);
  const left = day.filter(({ hour }) => midnight + hour >= t - BEFORE);
  const isKnown = left.length > 0 && left.every(({ soft }) => !soft);
  /* the rain of an hour falls before it */
  const startOf = ({ hour }: HourOfRain): number => hour - 1;
  const isNear = (one: HourOfRain): boolean => midnight + startOf(one) < t + AFTER;
  const wet = left.filter(isWet);
  const near = wet.filter(isNear);
  const worst = near.find(({ verdict }) => verdict === 'no') ?? near[0];
  const { clock } = format();
  if (worst) {
    const { icon, name } = REASONS[worst.reason!];
    const before = day.findLast(({ hour, reason }) => hour < worst.hour && reason !== worst.reason);
    const from = before ? ` from ${clock(before.hour)}` : '';
    return { icon, text: `${name}${from}, early or other landing possible` };
  }
  const [next] = wet;
  if (!next) return isKnown ? { icon: 'sun', text: 'No rain or storms' } : null;
  const { icon, name } = REASONS[next.reason!];
  const from = clock(startOf(next));
  return { icon, text: isKnown ? `Dry until ${from}` : `${name} from ${from}` };
}

/** The driver arrives this much before the landing and waits this much after it, h. */
const EARLY = 0.35;
const LATE = 0.5;
/** A time in steps of ten minutes. */
const inTens = (t: number, round = Math.round): number => round(t * 6) / 6;
const When = ({ t }: { readonly t: number | null }) => {
  if (t === null)
    return (
      <p class="driver-when">
        after <b>{timeText(inTens(S.t))}</b>
      </p>
    );
  const { clock } = format();
  const [from, to] = [inTens(t - EARLY, Math.floor), inTens(t + LATE, Math.ceil)];
  return (
    <p class="driver-when">
      <b>{timeText(inTens(t))}</b> {clock(hourOf(from))} to {clock(hourOf(to))}
    </p>
  );
};
const NoEnd = () => (
  <>
    <p class="driver-note">
      <Icon id="flag" />
      Choose a landing
    </p>
    <Button act="glide" label="Choose the landing on the map" tone="strong" wide>
      Choose on the map
    </Button>
  </>
);
const MAP = { width: 358, height: 250 };
function Pickup({ at, t, source }: End) {
  const note = weatherNote(at, t ?? S.t);
  return (
    <>
      <h2>{endName(at)}</h2>
      <When t={t} />
      <div class="driver-map">
        <Svg of={drawing('', { ...MAP, label: 'Map of the landing' }, miniMap(at, MAP.width, MAP.height))} />
      </div>
      {note && (
        <p class="driver-note">
          <Icon id={note.icon} />
          {note.text}
        </p>
      )}
      <div class="driver-doors">
        <a class="button" data-tone="plan" href={directions(at)} target="_blank" rel="noreferrer">
          <Icon id="car" size="lg" />
          Directions
        </a>
        <Button act="send-driver" label="Send this page to the driver">
          <Icon id="message" size="lg" />
          Send
        </Button>
      </div>
      <p class="quiet">{source}</p>
    </>
  );
}
export function Driver() {
  const end = endNow();
  return (
    <>
      <PageHead title="Pickup" />
      <div class="driver" data-scroll>
        {end ? <Pickup {...end} /> : <NoEnd />}
      </div>
    </>
  );
}
define({
  'send-driver': () =>
    sendLink(linkTo({ toDriver: true }), async () => {
      const end = endNow();
      if (!end) return undefined;
      const when = end.t === null ? `after ${timeText(inTens(S.t))}` : timeText(inTens(end.t));
      return `Pickup at ${endName(end.at)}, ${when}`;
    })
});
