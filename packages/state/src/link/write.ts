/** Writes the link to the current view. */
import type { Clock, Run } from '@av/feed';
import { encodePoints, latLon, METRIC, placeId, toKmh, type LatLon } from '@av/pilot';
import { formatGlidePolar } from '@av/versions';
import { encodeSchedule } from '@av/versions/schedule';
import { HOUR_MS } from '@av/air/math';
import { limitsOf, limitUnit } from '../limits.ts';
import { activeSchedule, unscheduledSpeed } from '../routes.ts';
import { glideWing, launchPage, NEW_MAP, OVERLAYS, type State } from '../state.ts';
import { nearestHour } from '../time.ts';
import { layerName, OVERLAY_NAMES, windStyleName } from './names.ts';
import { viewParts } from './zoom.ts';

/** Parameters in the order of the link. Undefined ones are left out. */
type Parts = Readonly<Record<string, string | undefined>>;
const timeText = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z');
const minuteText = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16)}Z`;
/** The nearest full UTC hour, the later one at half past in time zones with half hours. Forecasts have full UTC hours. */
const hourText = (clock: Clock, t: number): string =>
  timeText(Math.round(clock.ms(nearestHour(t)) / HOUR_MS) * HOUR_MS);
const rounded = (value: number): string => String(Math.round(value * 100) / 100);
const kmhText = (metresPerSecond: number): string => rounded(toKmh(metresPerSecond));
const flag = (is: boolean): string | undefined => (is ? '1' : undefined);

/** Every overlay is in the link, so it looks the same whatever the reader has selected. Without a layer it has the one of a new map. */
function mapParts({ map, model, above, xc }: State): Parts {
  const isXc = map.layer === 'xc';
  return {
    model: model ?? 'auto',
    field: map.layer === 'call' ? '0' : undefined,
    ridge: flag(map.layer === 'ridge'),
    xc: flag(isXc),
    ...(isXc && {
      xcShape: xc.shape,
      xcWin: xc.window,
      xcWing: xc.polar,
      xcHaz: xc.hatches ? undefined : '0'
    }),
    layer:
      map.layer === 'call' || map.layer === 'ridge' || isXc || map.layer === NEW_MAP.layer
        ? undefined
        : layerName(map.layer),
    ref: above ? 'agl' : 'msl',
    ...Object.fromEntries(OVERLAYS.map(id => [OVERLAY_NAMES[id], map[id] ? '1' : '0']))
  };
}
function windParts({ map }: State): Parts {
  const { height } = map;
  const style = map.wind ? windStyleName(map) : undefined;
  return {
    wstyle: style === 'trails' ? undefined : style,
    wheight: 'metres' in height ? String(height.metres) : { top: 'lift', surface: 'surface' }[height.kind]
  };
}
function routeParts(state: State, clock: Clock, run?: Pick<Run, 'model' | 'cycle' | 'buildId'> | null): Parts | null {
  const { route, t } = state;
  if (state.pane !== 'route' || route.points.length < 2) return null;
  const startMs = clock.ms(t);
  const schedule = activeSchedule(route, startMs, run, state.model);
  const { speed, overGround } = unscheduledSpeed(route);
  return {
    routeAt: timeText(startMs),
    routeControlled: flag(!!route.controlled),
    routeSpeed: kmhText(speed),
    routeMode: overGround ? 'ground' : undefined,
    routeSchedule: schedule ? encodeSchedule({ ...schedule, speed: route.speed, startMs }) : undefined,
    route: encodePoints(route.points)
  };
}
const glideStart = ({ glide: { from } }: State): LatLon | null => from && (from.spot ?? latLon(from.at));
function glideParts(state: State): Parts | null {
  const { glide } = state;
  const { ratio, speed, sink, goalHeight } = glideWing(state);
  const from = state.pane === 'glide' ? glideStart(state) : null;
  return (
    from && {
      glideMode: glide.still ? 'still' : undefined,
      glidePolar: formatGlidePolar([ratio, toKmh(speed), glide.startHeight, sink, goalHeight]),
      glide: placeId(from),
      glideTo: glide.goal ? placeId(latLon(glide.goal)) : undefined
    }
  );
}
function placeParts(state: State): Parts {
  const place = state.site ?? state.requested;
  if (!place || state.pane !== 'launch') return {};
  const page = launchPage(state);
  return {
    view: page ?? undefined,
    span: page ? `${state.span}d` : undefined,
    full: flag(page !== null && state.tall),
    /* also of a listed launch: it is shown while the launches load */
    name: place.name || undefined,
    aloft: place.aloft === undefined ? undefined : String(Math.round(place.aloft)),
    site: placeId(place)
  };
}
/** A shared link has the limits of the sender. The address keeps them for a reader without own limits, so that they survive a reload. */
function limitParts(state: State, sent: number | undefined): Parts {
  if (sent === undefined && (state.hasLimits || !state.senderLimits)) return {};
  const { wind, gust } = limitsOf(state);
  const unit = limitUnit(state);
  return {
    /* Rounding the converted limit can move a warning boundary by a whole mph. */
    limits: `${toKmh(wind)},${toKmh(gust)}`,
    limitUnit: unit === METRIC.wind ? undefined : unit,
    sent: sent === undefined ? undefined : minuteText(sent)
  };
}

export interface Sending {
  /** The time of a shared forecast, epoch ms. */
  readonly sent?: number;
  /** Opens the page for the driver. */
  readonly toDriver?: boolean;
  /** The arrival that the driver was told, epoch ms, on a driver link. read.ts reads it. */
  readonly arrival?: number | null;
  /** Active forecast run at the route start, used to check whether an XC schedule is still fresh. */
  readonly run?: Pick<Run, 'model' | 'cycle' | 'buildId'> | null;
}
export function writeLink(state: State, clock: Clock, { sent, toDriver = false, run, arrival }: Sending = {}): string {
  const parts: Parts = {
    ...viewParts(state.map),
    t: hourText(clock, state.t),
    ...mapParts(state),
    ...windParts(state),
    ...(routeParts(state, clock, run) ?? glideParts(state) ?? placeParts(state)),
    ...limitParts(state, sent),
    driver: flag(toDriver),
    routeArrive: arrival == null ? undefined : minuteText(arrival)
  };
  const query = new URLSearchParams(
    Object.entries(parts).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]]))
  );
  /* commas and colons are valid in a query, and the link is easier to read */
  return `?${query.toString().replace(/%2C/g, ',').replace(/%3A/g, ':')}`;
}
