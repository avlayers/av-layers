/** Applies a link to the state. Settings that the link does not contain are kept. */
import { latLon, toKmh, xy, type LatLon, type Pos } from '@av/pilot';
import { formatGlidePolar } from '@av/versions';
import { missedMoment, missedText, showMoment } from '../core/clock.ts';
import type { Linked } from '../core/link/index.ts';
import { openPage, openPane } from '../core/navigation.ts';
import { isSameLine, keepRoute, keptRoute, openRoute, scheduled } from '../core/routes.ts';
import { toast } from '../core/run.ts';
import { assign, NEW_MAP, NO_SCHEDULE, ownSpeed, pickupPlan, S, type GlideSettings } from '../core/state.ts';
import { PLACE_SCALE, requestPlace } from './open.ts';

function followMap({ camera, theme, model, layer, xc, height, above, map }: Linked): void {
  if (camera) {
    [S.map.x, S.map.y] = camera.at;
    S.map.k = camera.k;
  }
  if (theme) S.theme = theme;
  if (model !== undefined) S.model = model;
  if (xc) S.xc = { ...S.xc, ...xc };
  if (layer) assign(S.map, { layer, hidesLayer: false });
  if (height) S.map.height = height;
  if (above !== null) {
    S.above = above;
    if (!height && 'metres' in S.map.height && (S.map.height.kind === 'ground') !== above)
      S.map.height = NEW_MAP.height;
  }
  assign(S.map, map);
}
/** Whether a value of a link is the one of the pilot. The address of the page has them too, in round numbers. */
const isNear = (a: number, b: number): boolean => Math.abs(a - b) < 0.05;
/** The name of an own route that a link has replaced before it was saved. */
const REPLACED = 'Unnamed route';
function followRoute({ points, ...linked }: NonNullable<Linked['route']>): void {
  const { points: before } = S.route;
  if (before.length > 1 && !isSameLine(before, points) && !keptRoute(before)) keepRoute(before, REPLACED);
  const own = ownSpeed(S);
  const { overGround, schedule } = linked;
  const speed = linked.speed ?? own.speed;
  const isOwn = overGround === own.overGround && isNear(speed, own.speed) && !schedule;
  S.route = {
    ...S.route,
    points,
    controlled: linked.controlled,
    includeControlled: undefined,
    overGround: !!schedule || overGround,
    speed: schedule?.speed ?? speed,
    own: isOwn ? null : own,
    ...NO_SCHEDULE,
    ...(schedule && scheduled(schedule, schedule.polar, schedule.startMs, schedule.legSpeeds, schedule.launchDwellS))
  };
  openRoute();
}
function centreOn({ lat, lon }: LatLon): void {
  [S.map.x, S.map.y] = xy(lat, lon);
  S.map.k = PLACE_SCALE;
}
const wireWing = ({ ratio, speed, sink, goalHeight }: GlideSettings): string =>
  formatGlidePolar([ratio, toKmh(speed), 0, sink, goalHeight]);
const isOwnWing = (wing: GlideSettings): boolean => wireWing(wing) === wireWing(S.wing);
function followGlide({ from, to, still, polar }: NonNullable<Linked['glide']>, camera: Linked['camera']): void {
  const wing = { ...polar.wing, goalHeight: polar.goalHeight };
  S.glide = {
    from: { at: xy(from.lat, from.lon), spot: null },
    goal: to && xy(to.lat, to.lon),
    startHeight: polar.startHeight,
    along: null,
    still,
    tuned: false,
    wing: isOwnWing(wing) ? null : wing
  };
  openPane('glide');
  if (!camera) centreOn(from);
}
function followPlace(site: LatLon, { name, aloft, page, span, tall, camera }: Linked): void {
  requestPlace(site, { name, page, ...(aloft === null ? {} : { aloft }) });
  if (span) S.span = span;
  S.tall = tall && page !== null;
  if (!camera) centreOn(site);
}

export function follow(link: Linked): void {
  const { site, route, glide, limits, sent, toDriver } = link;
  followMap(link);
  const place = site ?? glide?.from ?? latLon(route?.points[0] ?? [S.map.x, S.map.y]);
  if (route) followRoute(route);
  else if (glide) followGlide(glide, link.camera);
  else if (site) followPlace(site, link);
  /* the hours of a day are those of the place that is open now */
  const start = route?.start ?? null;
  const ms = start ?? link.at;
  const pickup = toDriver ? pickupPlan() : null;
  if (ms !== null) showMoment({ ms, place, isExact: start !== null, pickup });
  if (limits || sent !== null) S.senderLimits = limits;
  if (sent !== null && site) {
    S.sent = { ms: sent };
    S.full = 'shared';
  }
  if (toDriver) openPage('pickup');
}
/** Says why the day of the opened link is not shown. For the time when the time zones are known. */
export function tellMissed(): void {
  const missed = S.sent ? null : missedMoment();
  if (missed !== null) toast('history', missedText(missed));
}

/** The linked landing stays useful even when the linked day is outside the forecast. */
export function missedPickup(): Pos | null {
  const { linked } = S;
  if (!linked?.pickup || linked.pickup !== pickupPlan() || linked.t !== S.t || missedMoment() === null) return null;
  return S.pane === 'route' ? S.route.points.at(-1)! : S.glide.goal;
}
