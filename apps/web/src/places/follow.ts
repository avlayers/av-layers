/** Puts the app where a link points: the last step of a start, after the phone's own memory. What a link does not say stays as it was. */
import { latLon, xy, type LatLon } from '@av/pilot';
import type { Linked } from '../core/link/index.ts';
import { act, tell } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayText, showMoment } from '../core/world.ts';
import { want } from './open.ts';

/** How close the map comes for a link that names a place but no view, pixels per unit. */
const CLOSE = 1.3;

function followMap({ camera, theme, model, layer, height, map }: Linked): void {
  if (camera) {
    [S.map.x, S.map.y] = camera.at;
    S.map.k = camera.k;
  }
  if (theme) S.theme = theme;
  if (model) S.model = model;
  if (layer) Object.assign(S.map, { layer, bare: false });
  if (height) S.map.height = height;
  Object.assign(S.map, map);
}
function followRoute({ points, overGround, speed }: NonNullable<Linked['route']>): void {
  S.route = { ...S.route, points, overGround, speed: speed ?? S.route.speed };
  act('route');
}
function comeTo({ lat, lon }: LatLon): void {
  [S.map.x, S.map.y] = xy(lat, lon);
  S.map.k = CLOSE;
}
function followGlide({ from, to, still, polar }: NonNullable<Linked['glide']>, camera: Linked['camera']): void {
  S.glide = {
    from: { kind: 'spot', at: xy(from.lat, from.lon) },
    goal: to && xy(to.lat, to.lon),
    extra: polar?.extra ?? S.glide.extra,
    spare: polar?.spare ?? S.glide.spare,
    still,
    back: null
  };
  if (polar) S.wing = polar.wing;
  S.pane = 'glide';
  if (!camera) comeTo(from);
}
function followPlace(site: LatLon, { name, page, tall, camera }: Linked): void {
  want(site, name || undefined, page);
  S.tall = tall && page !== null;
  if (!camera) comeTo(site);
}
/** The page of a sent link judges with the limits of whoever sent it; the reader's own come back when he opens the map. */
function followSender({ limits, pilot }: Linked, sent: number, over: number | null): void {
  S.sent = { ms: sent, over, own: { pilot: S.pilot, limits: S.limits } };
  if (limits) S.limits = limits;
  if (pilot) S.pilot = pilot;
  S.full = 'guest';
}

export function follow(link: Linked): void {
  const { site, route, glide, sent } = link;
  followMap(link);
  const place = site ?? glide?.from ?? latLon(route?.points[0] ?? [S.map.x, S.map.y]);
  const at = link.at ?? route?.start ?? null;
  const over = at === null || showMoment(at, place) ? null : at;
  if (route) followRoute(route);
  else if (glide) followGlide(glide, link.camera);
  else if (site) followPlace(site, link);
  if (sent !== null && site) followSender(link, sent, over);
  else if (over !== null) {
    const words = `${dayText(over)} is over`;
    tell('history', words, { text: words });
  }
}
