/** Where and when the open route or glide lands, and the commands of the page for the driver. */
import { roughArrival } from '@av/contracts/route-limits';
import { HOUR_MS } from '@av/air/math';
import { zoneNameBeside } from '@av/feed';
import { distance, latLon, lengthOf, type Pos } from '@av/pilot';
import {
  act,
  beforeDraw,
  clockNow,
  define,
  feed,
  isLoadingCommand,
  missedMoment,
  msOf,
  openPage,
  pickupPlan,
  S,
  timeText
} from '@av/state';
import { glideNow } from '../glide/model.ts';
import { nameOfTurn } from '../map/near.ts';
import { landsAt, roughText, routeNow, routeSpeedNow, verdictAlong } from '../route/flight.ts';
import { exportStatus, linkTo, sendLink } from './send.ts';

export interface Arrival {
  readonly at: Pos;
  readonly t: number;
  /** Where the time is from. */
  readonly source: string;
  readonly windNote?: string;
  /** Original epoch ms to forward with the same driver link. */
  readonly stated?: number;
  readonly rough?: boolean;
  /** The wind on the way is loading, so the time is one without it. */
  readonly isWaiting?: boolean;
}
export type End = Arrival | { readonly at: Pos; readonly t: null };
const FORECAST = { source: 'Landing, with forecast wind' };
const marked = (windNote: string) => ({ source: `Landing, ${windNote}`, windNote });
const PARTIAL = marked('partial wind forecast');
const NO_WIND = marked('without wind');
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
    return { at, t: S.t + len / speed / 3600, ...NO_WIND, rough: roughArrival(len, len), isWaiting };
  }
  const t = landsAt(flown);
  if (t === null) return { at, t: null };
  const covered = flown.stretches.reduce((n, { wind }) => (wind ? n + 1 : n), 0);
  const fallback = covered ? PARTIAL : NO_WIND;
  return { at, t, ...(covered === flown.stretches.length ? FORECAST : fallback), rough: flown.rough.at(-1)! };
}
/** Only for a goal that the glide reaches. */
function glideEnd(): End | null {
  const now = S.pane === 'glide' ? glideNow() : null;
  if (!now?.goal || !now.line?.ok) return null;
  /* A partial wind profile can contain both forecast and missing legs. Keep the destination. */
  if (!now.line.hasWind) return { at: now.goal, t: null };
  return {
    at: now.goal,
    t: S.t + now.line.minutes / 60,
    ...(S.glide.isWindless ? NO_WIND : FORECAST),
    isWaiting: !!now.waiting || exportStatus() === 'pending'
  };
}
/** The linked landing stays useful even when the linked day is outside the forecast. A driver link's stated arrival comes first. */
function landing(): End | null {
  const { linked } = S;
  if (linked?.pickup && linked.pickup === pickupPlan() && linked.t === S.t) {
    const at = S.pane === 'route' ? S.route.points.at(-1)! : S.glide.goal!;
    if (missedMoment() !== null) return { at, t: null };
    const { arrival } = linked;
    if (arrival && arrival > linked.ms) {
      const status = exportStatus();
      return {
        at,
        t: S.t + (arrival - linked.ms) / HOUR_MS,
        stated: arrival,
        source: 'Landing, as sent',
        isWaiting: status === 'pending' || status === 'unavailable'
      };
    }
  }
  return routeEnd() ?? glideEnd();
}

/** Pickup and Send keep directions but never give a time on the provisional device clock. */
export function endNow(): End | null {
  const end = landing();
  return end && clockNow().lack ? { at: end.at, t: null } : end;
}

/** A time in steps of ten minutes. */
export const inTens = (t: number, round = Math.round): number => round(t * 6) / 6;
/**
 * The short name of the departure's zone, that of `clockNow()`, if the landing is at another UTC offset at the arrival, else ''. It names
 * the times of the page and of the message, which keep the departure clock. A message sent while the landing's zone loads goes without it.
 */
export const zoneLabel = ({ at, t }: Arrival): string =>
  zoneNameBeside(clockNow(), feed().clock(latLon(at)), msOf(inTens(t)));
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
    const zone = zoneLabel(end);
    const time = roughText(timeText(inTens(end.t)), !!end.rough) + (zone && ` ${zone}`);
    const mark = end.windNote ? `, ${end.windNote}` : '';
    const url = linkTo({ toDriver: true, arrival: end.stated ?? null });
    if (!url) return;
    return sendLink(url, `Pickup at ${nameOfTurn(end.at)}, ${time}${mark}`);
  }
});
