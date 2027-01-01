/** Where and when the open route or glide lands, and the commands of the page for the driver. */
import { roughArrival } from '@av/contracts/route-limits';
import { aheadOf } from '@av/feed';
import { distance, latLon, lengthOf, type Pos } from '@av/pilot';
import {
  act,
  beforeDraw,
  clockNow,
  define,
  feed,
  isLoadingCommand,
  missedMoment,
  openPage,
  pickupPlan,
  S,
  timeText
} from '@av/state';
import { glideNow } from '../glide/model.ts';
import { nameOfTurn } from '../map/near.ts';
import { landsAt, roughText, routeNow, routeSpeedNow, verdictAlong } from '../route/flight.ts';
import { linkTo, sendLink } from './send.ts';

export interface Arrival {
  readonly at: Pos;
  readonly t: number;
  /** Where the time is from. */
  readonly source: string;
  readonly rough?: boolean;
  /** The wind on the way is loading, so the time is one without it. */
  readonly isWaiting?: boolean;
}
export type End = Arrival | { readonly at: Pos; readonly t: null };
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
    return { at, t: S.t + hours, source: 'Landing, XC schedule', rough: !!routeNow()?.rough.at(-1) };
  }
  if (overGround) return { at, t: S.t + lengthOf(points) / speed / 3600, source: 'Landing, ground speed' };
  const flown = routeNow();
  if (!flown) {
    const len = lengthOf(points);
    const isWaiting = !!verdictAlong(points).waiting;
    return { at, t: S.t + len / speed / 3600, source: NO_WIND, rough: roughArrival(len, len), isWaiting };
  }
  const t = landsAt(flown);
  if (t === null) return { at, t: null };
  return { at, t, source: flown.stretches.every(({ wind }) => wind) ? FORECAST : NO_WIND, rough: flown.rough.at(-1)! };
}
/** Only for a goal that the glide reaches. */
function glideEnd(): End | null {
  const now = S.pane === 'glide' ? glideNow() : null;
  if (!now?.goal || !now.line?.ok) return null;
  const hasWind = !S.glide.still && now.wind !== null;
  return {
    at: now.goal,
    t: S.t + now.line.minutes / 60,
    source: hasWind ? FORECAST : NO_WIND,
    isWaiting: !!now.waiting
  };
}
/** The linked landing stays useful even when the linked day is outside the forecast. */
export function endNow(): End | null {
  const { linked } = S;
  if (linked?.pickup && linked.pickup === pickupPlan() && linked.t === S.t && missedMoment() !== null) {
    const at = S.pane === 'route' ? S.route.points.at(-1)! : S.glide.goal!;
    return { at, t: null };
  }
  return routeEnd() ?? glideEnd();
}

/** A time in steps of ten minutes. */
export const inTens = (t: number, round = Math.round): number => round(t * 6) / 6;
/** The arrival on the clock of the departure, with its short zone name if the clock at the landing then shows another hour. */
export function arrivalText({ at, t }: Arrival): string {
  const text = timeText(inTens(t));
  const [start, landing] = [clockNow(), feed().clock(latLon(at))];
  const ms = start.ms(inTens(t));
  if (start.lack || landing.lack || aheadOf(ms, start.zone) === aheadOf(ms, landing.zone)) return text;
  const name = new Intl.DateTimeFormat('en-US', { timeZone: start.zone, timeZoneName: 'short' })
    .formatToParts(ms)
    .find(({ type }) => type === 'timeZoneName')?.value;
  return name ? `${text} ${name}` : text;
}
/** The landing for this page is chosen in the glide: its code is loading, or it is open. */
let choosing: 'soon' | 'now' | null = null;
/* the page opens again with the landing; a glide that failed to load or was left on the way is forgotten */
beforeDraw(() => {
  if (S.pane === 'glide' && choosing) choosing = 'now';
  if (choosing === 'soon' && !isLoadingCommand()) choosing = null;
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
    if (!end || end.t === null || end.isWaiting) return;
    const time = roughText(arrivalText(end), !!end.rough);
    const mark = end.source === NO_WIND ? ', without wind' : '';
    return sendLink(linkTo({ toDriver: true }), async () => `Pickup at ${nameOfTurn(end.at)}, ${time}${mark}`);
  }
});
