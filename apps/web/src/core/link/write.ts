/** Writes the link to the current view. */
import type { Clock } from '@av/feed';
import { zoomOf } from '@av/map';
import { encodePoints, latLon, toKmh, type LatLon } from '@av/pilot';
import { HOUR_MS } from '@av/sky/math';
import { limitsOf } from '../limits.ts';
import { isWide } from '../size.ts';
import { glideWing, launchPage, NEW_MAP, OVERLAYS, usedPane, type State } from '../state.ts';
import { nearestHour } from '../time.ts';
import { layerName, OVERLAY_NAMES, windStyleName } from './names.ts';

/** Parameters in the order of the link. Undefined ones are left out. */
type Parts = Readonly<Record<string, string | undefined>>;
const placeText = ({ lat, lon }: LatLon): string => `${lat.toFixed(5)},${lon.toFixed(5)}`;
const timeText = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z');
/** The nearest full UTC hour, the later one at half past in time zones with half hours. Forecasts have full UTC hours. */
const hourText = (clock: Clock, t: number): string =>
  timeText(Math.round(clock.ms(nearestHour(t)) / HOUR_MS) * HOUR_MS);
const rounded = (value: number): string => String(Math.round(value * 100) / 100);
const kmhText = (metresPerSecond: number): string => rounded(toKmh(metresPerSecond));
const flag = (is: boolean): string | undefined => (is ? '1' : undefined);

/** Every overlay is in the link, so it looks the same whatever the reader has selected. Without a layer it has the one of a new map. */
function mapParts({ map, model }: State): Parts {
  return {
    model: model ?? 'auto',
    field: map.layer === 'call' ? '0' : undefined,
    layer: map.layer === 'call' || map.layer === NEW_MAP.layer ? undefined : layerName(map.layer),
    ...Object.fromEntries(OVERLAYS.map(id => [OVERLAY_NAMES[id], map[id] ? '1' : '0']))
  };
}
function windParts({ map }: State): Parts {
  if (!map.wind) return {};
  const { height } = map;
  const style = windStyleName(map);
  const shown = { wstyle: style === 'trails' ? undefined : style };
  if (height.kind === 'top') return { ...shown, wheight: 'lift' };
  if (height.kind === 'surface') return { ...shown, wheight: 'surface' };
  return { ...shown, wheight: String(height.metres), ref: height.kind === 'sea' ? 'msl' : 'agl' };
}
function routeParts(state: State, clock: Clock): Parts | null {
  const { route, t } = state;
  if (usedPane(state) !== 'route' || route.points.length < 2) return null;
  return {
    routeAt: timeText(clock.ms(t)),
    routeSpeed: kmhText(route.speed),
    routeMode: route.overGround ? 'ground' : undefined,
    route: encodePoints(route.points)
  };
}
const glideStart = ({ glide: { from } }: State): LatLon | null => from && (from.spot ?? latLon(from.at));
function glideParts(state: State): Parts | null {
  const { glide } = state;
  const { ratio, speed, sink } = glideWing(state);
  const from = usedPane(state) === 'glide' ? glideStart(state) : null;
  return (
    from && {
      glideMode: glide.still ? 'still' : undefined,
      glidePolar: [rounded(ratio), kmhText(speed), ...[glide.startHeight, sink, glide.goalHeight].map(rounded)].join(),
      glide: placeText(from),
      glideTo: glide.goal ? placeText(latLon(glide.goal)) : undefined
    }
  );
}
/** The wide layout has a launch beside every pane. */
function placeParts(state: State): Parts {
  const { site, tall } = state;
  if (!site || (usedPane(state) !== 'launch' && !isWide())) return {};
  const page = launchPage(state);
  return {
    view: page ?? undefined,
    full: flag(page !== null && tall),
    name: site.kind === 'pin' && site.name ? site.name : undefined,
    site: placeText(site)
  };
}
/** A shared link has the limits of the sender. The address keeps them for a reader without own limits, so that they survive a reload. */
function limitParts(state: State, sent: number | undefined): Parts {
  if (sent === undefined && (state.hasLimits || !state.senderLimits)) return {};
  const { wind, gust } = limitsOf(state);
  return {
    limits: `${kmhText(wind)},${kmhText(gust)}`,
    sent: sent === undefined ? undefined : `${new Date(sent).toISOString().slice(0, 16)}Z`
  };
}

export interface Sending {
  /** The time of a shared forecast, epoch ms. */
  readonly sent?: number;
  /** Opens the page for the driver. */
  readonly toDriver?: boolean;
}
export function writeLink(state: State, clock: Clock, { sent, toDriver = false }: Sending = {}): string {
  const { map, t } = state;
  const { lat, lon } = latLon([map.x, map.y]);
  const parts: Parts = {
    lat: lat.toFixed(4),
    lon: lon.toFixed(4),
    z: zoomOf(map.k).toFixed(2),
    t: hourText(clock, t),
    ...mapParts(state),
    ...windParts(state),
    ...(routeParts(state, clock) ?? glideParts(state) ?? placeParts(state)),
    ...limitParts(state, sent),
    driver: flag(toDriver)
  };
  const query = new URLSearchParams(
    Object.entries(parts).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]]))
  );
  /* commas and colons are valid in a query, and the link is easier to read */
  return `?${query.toString().replace(/%2C/g, ',').replace(/%3A/g, ':')}`;
}
