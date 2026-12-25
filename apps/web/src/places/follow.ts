/** Applies a link to the state. Settings that the link does not contain are kept. */
import { latLon, xy, type LatLon } from '@av/pilot';
import { missedText, showMoment } from '../core/clock.ts';
import type { Linked } from '../core/link/index.ts';
import { openPane } from '../core/navigation.ts';
import { act, toast } from '../core/run.ts';
import { assign, S } from '../core/state.ts';
import { requestPlace } from './open.ts';

/** Scale of the map for a link that has a place but no view, px per unit. */
const PLACE_SCALE = 1.3;

function followMap({ camera, theme, model, layer, height, map }: Linked): void {
  if (camera) {
    [S.map.x, S.map.y] = camera.at;
    S.map.k = camera.k;
  }
  if (theme) S.theme = theme;
  if (model) S.model = model;
  if (layer) assign(S.map, { layer, hidesLayer: false });
  if (height) S.map.height = height;
  assign(S.map, map);
}
function followRoute({ points, overGround, speed }: NonNullable<Linked['route']>): void {
  const own = { speed: S.route.speed, overGround: S.route.overGround };
  S.route = { ...S.route, points, overGround, speed: speed ?? own.speed, own };
  act('route');
}
function centreOn({ lat, lon }: LatLon): void {
  [S.map.x, S.map.y] = xy(lat, lon);
  S.map.k = PLACE_SCALE;
}
function followGlide({ from, to, still, polar }: NonNullable<Linked['glide']>, camera: Linked['camera']): void {
  S.glide = {
    from: { kind: 'spot', at: xy(from.lat, from.lon) },
    goal: to && xy(to.lat, to.lon),
    startHeight: polar?.startHeight ?? S.glide.startHeight,
    goalHeight: polar?.goalHeight ?? S.glide.goalHeight,
    still,
    wing: polar?.wing ?? S.wing
  };
  openPane('glide');
  if (!camera) centreOn(from);
}
function followPlace(site: LatLon, { name, page, tall, camera }: Linked): void {
  requestPlace(site, name || undefined, page);
  S.tall = tall && page !== null;
  if (!camera) centreOn(site);
}
/** A shared forecast uses the limits of its sender until the map opens. */
function followSender({ limits, pilot }: Linked, sent: number, missed: number | null): void {
  S.sent = { ms: sent, missed, own: { pilot: S.pilot, limits: S.limits } };
  if (limits) S.limits = limits;
  if (pilot) S.pilot = pilot;
  S.full = 'guest';
}

export function follow(link: Linked): void {
  const { site, route, glide, sent } = link;
  followMap(link);
  const place = site ?? glide?.from ?? latLon(route?.points[0] ?? [S.map.x, S.map.y]);
  const at = link.at ?? route?.start ?? null;
  const missed = at === null || showMoment(at, place) ? null : at;
  if (route) followRoute(route);
  else if (glide) followGlide(glide, link.camera);
  else if (site) followPlace(site, link);
  if (sent !== null && site) followSender(link, sent, missed);
  else if (missed !== null) toast('history', missedText(missed), { text: missedText(missed) });
}
