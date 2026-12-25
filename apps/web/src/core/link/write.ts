/** The address of what is on the screen. */
import type { Clock } from '@av/feed';
import { zoomOf } from '@av/map';
import { encodePoints, latLon, toKmh, type LatLon } from '@av/pilot';
import type { LaunchPage, State } from '../state.ts';
import { callLayer, callPage, callWindStyle } from './names.ts';

/** Names and values in the order they are written. What is undefined is left out. */
type Parts = Readonly<Record<string, string | undefined>>;
const near = ({ lat, lon }: LatLon): string => `${lat.toFixed(5)},${lon.toFixed(5)}`;
const moment = (clock: Clock, t: number): string => new Date(clock.ms(t)).toISOString().replace('.000Z', 'Z');
const speed = (metresPerSecond: number): string => String(Math.round(toKmh(metresPerSecond)));
const flag = (is: boolean): string | undefined => (is ? '1' : undefined);

function mapParts({ map, model }: State): Parts {
  return {
    model: model ?? 'auto',
    layer: map.layer === 'call' ? undefined : callLayer(map.layer),
    airspace: flag(map.airspace)
  };
}
function windParts({ map }: State): Parts {
  if (!map.wind) return {};
  const { height } = map;
  const style = callWindStyle(map);
  const shown = { wind: '1', wstyle: style === 'trails' ? undefined : style };
  if ('metres' in height)
    return { ...shown, wheight: String(height.metres), ref: height.kind === 'sea' ? 'msl' : 'agl' };
  return { ...shown, wheight: height.kind === 'top' ? 'lift' : 'surface' };
}
function routeParts({ pane, route, t }: State, clock: Clock): Parts | null {
  if (pane !== 'route' || route.points.length < 2) return null;
  return {
    routeAt: moment(clock, t),
    routeSpeed: speed(route.speed),
    routeMode: route.overGround ? 'ground' : undefined,
    route: encodePoints(route.points)
  };
}
function glideParts({ pane, glide, site, wing }: State): Parts | null {
  if (pane !== 'glide') return null;
  const from = glide.from.kind === 'spot' ? latLon(glide.from.at) : site;
  return (
    from && {
      glideMode: glide.still ? 'still' : undefined,
      glidePolar: [wing.ratio, speed(wing.speed), glide.extra, wing.sink, glide.spare].join(),
      glide: near(from),
      glideTo: glide.goal ? near(latLon(glide.goal)) : undefined
    }
  );
}
function placeParts({ pane, page, site, tall }: State): Parts {
  if (pane !== 'launch' || !site) return {};
  return {
    view: page ? (callPage(page as LaunchPage) ?? undefined) : undefined,
    page: page ?? undefined,
    full: flag(page !== null && tall),
    name: site.kind === 'pin' && site.name ? site.name : undefined,
    site: near(site)
  };
}
/** A link for somebody else carries the limits the call was made with. */
function sentParts({ pilot, limits }: State, sent: number): Parts {
  const { wind, gust, land, climb, gap } = limits;
  return {
    by: pilot,
    limits: [speed(wind), speed(gust), speed(land), climb, gap].join(),
    sent: `${new Date(sent).toISOString().slice(0, 16)}Z`
  };
}

/** `sent` marks a link that is made for somebody else, epoch ms. */
export function writeLink(state: State, clock: Clock, sent?: number): string {
  const { map, t } = state;
  const { lat, lon } = latLon([map.x, map.y]);
  const parts: Parts = {
    lat: lat.toFixed(4),
    lon: lon.toFixed(4),
    z: zoomOf(map.k).toFixed(2),
    t: moment(clock, t),
    ...mapParts(state),
    ...windParts(state),
    ...(routeParts(state, clock) ?? glideParts(state) ?? placeParts(state)),
    ...(sent === undefined ? {} : sentParts(state, sent))
  };
  const query = new URLSearchParams(
    Object.entries(parts).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]]))
  );
  /* commas and colons need no escape, and people read these addresses */
  return `?${query.toString().replace(/%2C/g, ',').replace(/%3A/g, ':')}`;
}
