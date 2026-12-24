/** Puts the app where a link points: the last step of a start, after the phone's own memory. What a link does not say stays as it was. */
import { kmh, latLon, xy } from '@av/pilot';
import { linkedHour, type Linked } from './link.ts';
import { want } from './places.ts';
import { act } from './run.ts';
import { S } from './state.ts';
import { feed } from './world.ts';

/** How close the map comes for a link that names a place but no view. */
const CLOSE = 1.3;
export function follow(link: Linked): void {
  const { map } = S;
  const { camera, site, route, glide } = link;
  if (camera) {
    [map.x, map.y] = camera.at;
    map.k = camera.k;
  }
  if (link.theme) S.theme = link.theme;
  if (link.model) S.model = link.model;
  if (link.layer) {
    map.layer = link.layer;
    map.bare = false;
  }
  Object.assign(map, link.map);
  if (link.height) map.height = link.height;
  const place = site ?? glide?.from ?? latLon(route?.points[0] ?? [map.x, map.y]);
  const clock = feed().clock(place);
  const at = link.at ?? route?.start ?? null;
  if (at !== null) S.t = linkedHour(clock, at);
  if (route) {
    S.route = { ...S.route, points: route.points, overGround: route.overGround, speed: route.speed ?? S.route.speed };
    act('route');
  } else if (glide) {
    const [ratio, speed, extra, sink, spare] = glide.polar ?? [];
    S.glide = {
      from: { kind: 'spot', at: xy(glide.from.lat, glide.from.lon) },
      goal: glide.to && xy(glide.to.lat, glide.to.lon),
      extra: extra ?? S.glide.extra,
      spare: spare ?? S.glide.spare,
      still: glide.still,
      back: null
    };
    if (ratio !== undefined && speed !== undefined && sink !== undefined) S.wing = { ratio, speed: kmh(speed), sink };
    S.pane = 'glide';
    map.layer = 'call';
  } else if (site) {
    want(site, link.name || undefined, link.page);
    S.tall = link.tall && link.page !== null;
    if (!camera) {
      [map.x, map.y] = xy(site.lat, site.lon);
      map.k = CLOSE;
    }
  }
  if (link.sent !== null && site) {
    /* the page of a sent link judges with the limits of whoever sent it; the reader's own come back when he opens the map */
    S.sent = { t: clock.t(link.sent), asSent: false, own: { pilot: S.pilot, limits: S.limits } };
    if (link.limits) S.limits = link.limits;
    if (link.pilot) S.pilot = link.pilot;
    S.full = 'guest';
  }
}
