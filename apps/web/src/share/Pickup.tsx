/** The page for the driver: where and when to pick up the pilot. */
import { valueOf } from '@av/feed';
import { distance, isWarning, latLon, lengthOf, NO_CALL, rainCall, REASONS, type Pos } from '@av/pilot';
import { HOUR_MS } from '@av/air/math';
import { drawing } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { Button, Icon, Sign, Svg } from '@av/ui';
import { clockNow, missedMoment, timeText } from '../core/clock.ts';
import { weekOf } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { openPage } from '../core/navigation.ts';
import { act, beforeDraw, define } from '../core/run.ts';
import { pickupPlan, S } from '../core/state.ts';
import { dayOf, lastHour } from '../core/time.ts';
import { glideNow } from '../glide/model.ts';
import { glideGround } from '../glide/start.ts';
import { miniMap } from '../map/mini.ts';
import { nameOfTurn } from '../map/near.ts';
import { PageHead } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { directions } from '../places/elsewhere.ts';
import { landsAt, routeNow, routeSpeedNow } from '../route/flight.ts';
import { linkTo, sendLink } from './send.ts';

interface Arrival {
  readonly at: Pos;
  readonly t: number;
  /** Where the time is from. */
  readonly source: string;
}
type End = Arrival | { readonly at: Pos; readonly t: null };
const FORECAST = 'Landing, with forecast wind';
const NO_WIND = 'Landing, without wind';
/** A shared XC task keeps its destination when the departure forecast cannot confirm the schedule. */
function routeEnd(): End | null {
  const { points } = S.route;
  if (S.pane !== 'route' || points.length < 2) return null;
  const at = points.at(-1)!;
  const { speed, schedule, overGround } = routeSpeedNow(points, S.t);
  if (S.route.scheduledRun && !schedule) return { at, t: null };
  if (schedule) {
    let hours = schedule.launchDwellS / 3600;
    for (let i = 0; i < schedule.legSpeeds.length; i++)
      hours += distance(points[i]!, points[i + 1]!) / schedule.legSpeeds[i]! / 3600;
    return { at, t: S.t + hours, source: 'Landing, XC schedule' };
  }
  if (overGround) return { at, t: S.t + lengthOf(points) / speed / 3600, source: 'Landing, ground speed' };
  const flown = routeNow();
  if (!flown) return { at, t: S.t + lengthOf(points) / speed / 3600, source: NO_WIND };
  const t = landsAt(flown);
  if (t === null) return { at, t: null };
  return { at, t, source: flown.stretches.every(({ wind }) => wind) ? FORECAST : NO_WIND };
}
/** Only for a goal that the glide reaches. */
function glideEnd(): End | null {
  const now = S.pane === 'glide' ? glideNow() : null;
  if (!now?.goal || !now.line?.ok) return null;
  const hasWind = !S.glide.still && now.wind !== null;
  return { at: now.goal, t: S.t + now.line.minutes / 60, source: hasWind ? FORECAST : NO_WIND };
}
/** The linked landing stays useful even when the linked day is outside the forecast. */
function endNow(): End | null {
  const { linked } = S;
  if (linked?.pickup && linked.pickup === pickupPlan() && linked.t === S.t && missedMoment() !== null) {
    const at = S.pane === 'route' ? S.route.points.at(-1)! : S.glide.goal!;
    return { at, t: null };
  }
  return routeEnd() ?? glideEnd();
}

interface Note {
  readonly icon: IconName;
  readonly text: string;
  /** No rain and no storm: the icon is enough. */
  readonly isDry?: true;
}
/** Weather counts from this long before the landing. Until this long after it, it may end the flight early, h. */
const BEFORE = 3;
const AFTER = 1.5;
/** Rain intervals end at full UTC hours, including across a local clock change. */
function weatherNote(at: Pos, t: number): Note | null {
  const week = valueOf(weekOf(latLon(at)));
  if (!week) return null;
  const zone = clockNow();
  // The clock resolves minutes. Keep the fraction for intervals just inside the window.
  const minute = Math.floor(t * 60) / 60;
  const arrival = zone.ms(minute) / HOUR_MS + (t - minute);
  const first = Math.ceil(arrival - BEFORE);
  const daylight = zone.ms(dayOf(t) * 24 + lastHour()) / HOUR_MS;
  const last = Math.ceil(Math.max(arrival + AFTER, daylight));
  const hours = Array.from({ length: last - first + 1 }, (_, i) => {
    const hour = first + i;
    const air = week.at(hour * HOUR_MS);
    return { hour, ...(air ? rainCall(air) : NO_CALL) };
  });
  const isKnown = hours.length > 0 && hours.every(({ soft }) => !soft);
  const wet = hours.filter(({ verdict }) => isWarning(verdict));
  const near = wet.filter(({ hour }) => hour - 1 < arrival + AFTER);
  const worst = near.find(({ verdict }) => verdict === 'no') ?? near[0];
  const clock = (hour: number) => format().clock(zone.t(hour * HOUR_MS));
  if (worst) {
    const { icon, name } = REASONS[worst.reason!];
    const before = hours.findLast(({ hour, reason }) => hour < worst.hour && reason !== worst.reason);
    const from = before ? ` from ${clock(before.hour)}` : '';
    return { icon, text: `${name}${from}, early or other landing possible` };
  }
  const [next] = wet;
  if (!next) return isKnown ? { icon: 'sun', text: 'No rain or storms', isDry: true } : null;
  const { icon, name } = REASONS[next.reason!];
  const from = clock(next.hour - 1);
  return { icon, text: isKnown ? `Dry until ${from}` : `${name} from ${from}` };
}

/** The driver arrives this much before the landing and waits this much after it, h. */
const EARLY = 0.35;
const LATE = 0.5;
/** A time in steps of ten minutes. */
const inTens = (t: number, round = Math.round): number => round(t * 6) / 6;
const When = ({ t, source }: Arrival) => {
  const { clock } = format();
  const [from, to] = [inTens(t - EARLY, Math.floor), inTens(t + LATE, Math.ceil)];
  return (
    <p class="pickup-when" data-hold={source}>
      <b>{timeText(inTens(t))}</b> {clock(from)}–{clock(to)}
    </p>
  );
};
const NoteLine = ({ icon, text, isDry }: Note) => (
  <p class="pickup-note">
    {isDry ? (
      <Sign icon={icon} name={text} />
    ) : (
      <>
        <Icon id={icon} />
        {text}
      </>
    )}
  </p>
);
function NoEnd() {
  /* the glide has a goal, but its ground is still loading or could not be loaded */
  if (S.pane === 'glide' && S.glide.goal && !glideNow()) return <Nothing of={glideGround()} />;
  return (
    <Button act="choose-landing" label="Choose a landing" tone="strong" wide>
      <Icon id="flag" size="lg" />
      Choose a landing
    </Button>
  );
}
const MAP = { width: 358, height: 250 };
function Meeting(end: End) {
  const { at, t } = end;
  const note = t === null ? null : weatherNote(at, t);
  return (
    <>
      <h2>{nameOfTurn(at)}</h2>
      {end.t === null ? <p class="pickup-when">Arrival unavailable</p> : <When {...end} />}
      <div class="pickup-map">
        <Svg of={drawing('', { ...MAP, label: 'Map of the landing' }, miniMap(at, MAP.width, MAP.height))} />
      </div>
      {note && <NoteLine {...note} />}
      <div class="pickup-doors">
        <a class="button" data-tone="plan" href={directions(at)} target="_blank" rel="noreferrer">
          <Icon id="car" size="lg" />
          Directions
        </a>
        {t !== null && (
          <Button act="send-driver" label="Send this page to the driver">
            <Icon id="message" size="lg" />
            Send
          </Button>
        )}
      </div>
    </>
  );
}
export function Pickup() {
  const end = endNow();
  return (
    <>
      <PageHead />
      <div class="pickup" data-scroll>
        {end ? <Meeting {...end} /> : <NoEnd />}
      </div>
    </>
  );
}
/** The landing for this page is chosen in the glide: its code is loading, or it is open. */
let choosing: 'soon' | 'now' | null = null;
/* the page opens again with the landing */
beforeDraw(() => {
  if (S.pane === 'glide' && choosing) choosing = 'now';
  if (choosing !== 'now') return;
  const isChosen = glideEnd() !== null;
  if (S.pane !== 'glide' || isChosen) choosing = null;
  if (isChosen) openPage('pickup');
});
define({
  'choose-landing'() {
    choosing = 'soon';
    act('glide');
  },
  'send-driver'() {
    const end = endNow();
    if (!end || end.t === null) return;
    return sendLink(
      linkTo({ toDriver: true }),
      async () => `Pickup at ${nameOfTurn(end.at)}, ${timeText(inTens(end.t))}`
    );
  }
});
