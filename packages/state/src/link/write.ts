/** Writes the link to the current view. */
import type { Clock } from '@av/feed';
import { encodePoints, latLon, METRIC, placeId, toKmh, type LatLon } from '@av/pilot';
import { formatGlidePolar } from '@av/versions';
import { encodeSchedule } from '@av/versions/schedule';
import { limitsOf, limitUnit } from '../limits.ts';
import { checkSchedule, unscheduledSpeed, type RunCheck } from '../routes.ts';
import { glideWing, launchPage, selectedPlace, NEW_MAP, OVERLAYS, type State } from '../state.ts';
import { forecastHourMs } from '../time.ts';
import { layerName, OVERLAY_NAMES, windStyleName } from './names.ts';
import { viewParts } from './zoom.ts';

/** Parameters in the order of the link. Undefined ones are left out. */
type Parts = Readonly<Record<string, string | undefined>>;
const timeText = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z');
const minuteText = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16)}Z`;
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
type Check = ReturnType<typeof checkSchedule>;
export function planExport(state: State, clock: Clock, run: Sending['run']): Check {
  const { pane, route, t, model } = state;
  if ((pane === 'route' && route.beforeDrag) || (pane === 'glide' && state.glide.from?.pending))
    return { kind: 'pending', schedule: null };
  if (pane !== 'route' || !route.scheduledRun || route.points.length < 2) return { kind: 'ordinary', schedule: null };
  return checkSchedule(route, clock.ms(t), run, model);
}
function routeParts(state: State, clock: Clock, schedule: Check['schedule']): Parts | null {
  const { route, t } = state;
  if (state.pane !== 'route' || route.points.length < 2) return null;
  const startMs = clock.ms(t);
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
      glideMode: glide.isWindless ? 'still' : undefined,
      glidePolar: formatGlidePolar([ratio, toKmh(speed), glide.startHeight, sink, goalHeight]),
      glide: placeId(from),
      glideTo: glide.goal ? placeId(latLon(glide.goal)) : undefined
    }
  );
}
function placeParts(state: State): Parts {
  const place = selectedPlace(state);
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
function limitParts(state: State, shared: boolean): Parts {
  if (!shared && (state.hasLimits || !state.senderLimits)) return {};
  const { wind, gust } = limitsOf(state);
  const unit = limitUnit(state);
  return {
    /* Rounding the converted limit can move a warning boundary by a whole mph. */
    limits: `${toKmh(wind)},${toKmh(gust)}`,
    limitUnit: unit === METRIC.wind ? undefined : unit
  };
}

export interface Sending {
  /** Epoch ms. A preview captures the sender's limits and gets its timestamp on Copy or Send. */
  readonly sent?: number | 'preview';
  /** Opens the page for the driver. */
  readonly toDriver?: boolean;
  /** The arrival that the driver was told, epoch ms, on a driver link. read.ts reads it. */
  readonly arrival?: number | null;
  /** Active forecast run at the route start, used to check whether an XC schedule is still fresh. */
  readonly run?: RunCheck | null;
}
/** No address change or explicit export can silently drop an XC schedule under review. */
export function prepareLink(state: State, clock: Clock, how: Sending) {
  const { kind, schedule } = planExport(state, clock, how.run);
  const query = kind === 'pending' ? null : serialize(state, clock, how, schedule);
  return { kind, query };
}
/** @internal Fixture links explicitly discard an unverified schedule. The app uses prepareLink and handles pending. */
export function writeLink(state: State, clock: Clock, how: Sending = {}): string {
  const { query } = prepareLink(state, clock, { ...how, run: how.run ?? null });
  if (query === null) throw new Error('Cannot encode a pending plan');
  return query;
}
export const stampLink = (url: string, sent: number): string => `${url}&sent=${minuteText(sent)}`;
function serialize(
  state: State,
  clock: Clock,
  { sent, toDriver = false, arrival }: Sending,
  schedule: Check['schedule']
): string {
  const parts: Parts = {
    ...viewParts(state.map),
    t: timeText(forecastHourMs(clock, state.t)),
    ...mapParts(state),
    ...windParts(state),
    ...(routeParts(state, clock, schedule) ?? glideParts(state) ?? placeParts(state)),
    ...limitParts(state, sent !== undefined),
    driver: flag(toDriver),
    routeArrive: arrival == null ? undefined : minuteText(arrival)
  };
  const query = new URLSearchParams(
    Object.entries(parts).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]]))
  );
  /* commas and colons are valid in a query, and the link is easier to read */
  const link = `?${query.toString().replace(/%2C/g, ',').replace(/%3A/g, ':')}`;
  return typeof sent === 'number' ? stampLink(link, sent) : link;
}
