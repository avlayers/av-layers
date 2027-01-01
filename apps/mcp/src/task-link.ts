import { KPH_PER_MPS } from '@av/contracts/units';
import type { PinnedBuild } from '@av/client';
import { appendRouteParams, parseLinkedUnits, routeParams } from '@av/client/route/link';
import { cumulativeM, decodeRoute, encodeRoute, type Turnpoint } from '@av/client/route/model';
import { scoreRoute } from '@av/client/route/score';
import type { ModelId } from '@av/contracts/publication';
import { isXcPolar, XC_POLARS, type XcPolarId } from '@av/contracts/layers';
import { decodeLine, encodePoints } from '@av/pilot';
import { scheduleKmh, encodeSchedule, readSchedule } from '@av/versions/schedule';
import { MODEL_IDS } from '@av/contracts/models';
import { utcMinute } from './hours.ts';
import { iso, mapLink, TIMESTAMP, type Selection } from './plan.ts';
import { AskError, type Options } from './runs.ts';

export interface Pace {
  speed_kmh?: number;
  speed_basis?: 'ground' | 'still_air';
}

export interface Task extends Selection, Pace {
  url?: string;
  points?: Turnpoint[];
  fixed_hour?: boolean;
  land_by?: string;
  pickup?: boolean;
  wave?: boolean;
  airspace?: boolean;
  detail?: 'legs' | 'summary';
}

export function geometry(points: readonly Turnpoint[]) {
  const score = scoreRoute(points);
  return { kind: score.kind, closed: score.closed, scored_km: Math.round(score.scoredDistanceM / 10) / 100,
    closing_gap_m: Math.round(score.closingGapM), multiplier: score.multiplier, points: Math.round(score.points * 100) / 100 };
}

export const clearanceWarning = { controlled_airspace: 'check_clearance' } as const;

export function taskLink(options: Options, build: PinnedBuild, valid: string, points: readonly Turnpoint[],
  args: Selection & Pace & { routeControlled?: boolean }, startMs: number, legSpeeds?: readonly number[], dwellS?: number, wing?: XcPolarId | null) {
  const url = mapLink(options, build, points[0]!, valid, args.units), params = url.searchParams;
  params.delete('site');
  if (wing) params.set('xcWing', wing);
  const route = encodeRoute(points);
  params.set('route', route);
  appendRouteParams(params, { route, routeControlled: args.routeControlled, routeAt: iso(startMs), routeSpeed: args.speed_kmh,
    routeSpeedMode: args.speed_basis === 'ground' ? 'ground' : 'air', routeLegSpeeds: legSpeeds, routeLaunchDwellS: dwellS, routeFit: true });
  const written = routeParams(params);
  if (!written.route || !decodeRoute(written.route) || (legSpeeds && !written.routeLegSpeeds)
    || (dwellS && written.routeLaunchDwellS !== dwellS)) throw new AskError('The route or schedule cannot be shared');
  return url.href;
}

// V2 opens the latest forecast and checks the schedule's identity before using its timings. It shows the arrival stated here until the plan changes.
export function driverLink(appUrl: string, build: PinnedBuild, arrivalMs: number) {
  const url = new URL(appUrl), params = url.searchParams;
  const { route, routeLegSpeeds, routeLaunchDwellS, routeAt, routeSpeed } = routeParams(params);
  const line = route && decodeLine(route);
  if (!routeSpeed || !routeAt || !line || encodePoints(line) !== route) return;
  if (routeLegSpeeds || routeLaunchDwellS) {
    const polar = params.get('xcWing');
    if (!routeLegSpeeds || !isXcPolar(polar)) return;
    const { model, cycle, buildId } = build.manifest;
    params.set('routeSchedule', encodeSchedule({ model, cycle: Date.parse(cycle), buildId, polar,
      startMs: Date.parse(routeAt), speed: routeSpeed / KPH_PER_MPS, launchDwellS: routeLaunchDwellS ?? 0,
      legSpeeds: routeLegSpeeds.map(kmh => kmh / KPH_PER_MPS) }));
  }
  for (const key of ['run', 'routeLegs', 'routeDwell', 'routeFit', 'xcWing']) params.delete(key);
  url.pathname = '/v2/';
  params.set('routeArrive', utcMinute(arrivalMs));
  params.set('driver', '1');
  return { driver_url: url.href, driver_forecast: 'latest' as const };
}

function readLink(url: string, origin: string) {
  const invalid = () => new AskError('Give a complete Windmark task link or ordered turnpoints');
  if (!URL.canParse(url)) throw invalid();
  const link = new URL(url), params = link.searchParams;
  if (![origin, 'https://www.windmark.app', 'https://windmark.app'].includes(link.origin)
    || !/^\/(?:v[12]\/?)?$/.test(link.pathname) || link.username || link.password || link.hash) throw invalid();
  for (const key of params.keys()) if (params.getAll(key).length > 1) throw invalid();
  const state = routeParams(params), points = state.route && decodeRoute(state.route);
  const model = params.get('model') ?? undefined, run = params.get('run') ?? undefined;
  const units = parseLinkedUnits(params), wing = params.get('xcWing');
  if (!points || encodeRoute(points) !== state.route
    || (model !== undefined && model !== 'auto' && !MODEL_IDS.some(id => id === model))
    || (run !== undefined && (!/^[\w-]{1,128}$/.test(run) || !model || model === 'auto'))
    || (params.has('units') && !units?.system) || (params.has('climb') && !units?.climb) || (params.has('wunit') && !units?.wind)
    || (params.has('routeControlled') && !state.routeControlled)
    || (params.has('routeAt') && (!state.routeAt || !TIMESTAMP.safeParse(params.get('routeAt')).success || !/(Z|[+-]\d\d:\d\d)$/.test(params.get('routeAt')!)))
    || (params.has('routeSpeed') && !state.routeSpeed)
    || (params.has('routeMode') && (!state.routeSpeed || !['air','ground'].includes(params.get('routeMode')!)))
    || (params.has('routeDwell') && !state.routeLaunchDwellS)
    || (params.has('routeLegs') && (state.routeLegSpeeds?.length !== points.length - 1 || params.get('routeLegs')!.split(',').some(s => !s)))) throw invalid();
  const schedule = state.routeAt && state.routeSpeed
    ? readSchedule(params.get('routeSchedule'), Date.parse(state.routeAt), points.length - 1, XC_POLARS) : null;
  if (params.has('routeSchedule') && (!schedule || schedule.buildId === 'sample' || !MODEL_IDS.some(id => id === schedule.model)
    || run || state.routeLegSpeeds || state.routeLaunchDwellS)) throw invalid();
  return { ...state, points, model: model as ModelId | 'auto' | undefined, run, units: units ?? undefined,
    schedule, wing: schedule?.polar ?? (isXcPolar(wing) ? wing : undefined) };
}

function selectedRun(args: Pick<Task, 'model' | 'run'>, link?: { readonly model?: ModelId | 'auto'; readonly run?: string }) {
  const model = args.model ?? link?.model;
  return { model, run: args.run ?? (model === link?.model ? link?.run : undefined) };
}

/** Whether a route call reads the run carried in `args.url`. */
export function usesLinkRun(args: Pick<Task, 'url' | 'model' | 'run'>, origin: string): boolean {
  if (args.run || !args.url) return false;
  try {
    return !!selectedRun(args, readLink(args.url, origin)).run;
  } catch {
    return false;
  }
}

export function taskInput(args: Task, origin: string) {
  const link = args.url ? readLink(args.url, origin) : undefined;
  const points = link?.points ?? args.points!;
  const shared = link?.points ?? decodeRoute(encodeRoute(points));
  if (!shared || cumulativeM(shared).some((m, i, ms) => i && m <= ms[i-1]!)) {
    throw new AskError('Give distinct consecutive turnpoints on a route up to 500 km');
  }
  const start = args.start ?? link?.routeAt;
  if (!start) throw new AskError('Give a departure in start');
  const { model, run } = selectedRun(args, link);
  const legacy = !!(link?.routeLegSpeeds || link?.routeLaunchDwellS);
  const changed = args.speed_kmh !== undefined || !!args.fixed_hour;
  const schedule = changed ? undefined : link?.schedule ?? undefined;
  if ((legacy && !changed && (args.start || !run || run !== link?.run || model !== link?.model))
    || (schedule && (args.start || run || model !== link?.model))) {
    throw new AskError('A changed or unpinned task needs speed_kmh and speed_basis for a fresh calculation');
  }
  const speed_kmh = schedule ? scheduleKmh(schedule.speed) : args.speed_kmh ?? link?.routeSpeed ?? undefined;
  const speed_basis = args.speed_basis ?? (schedule || link?.routeSpeedMode === 'ground' ? 'ground' : 'still_air');
  if (!speed_kmh && !args.fixed_hour) throw new AskError('Give speed_kmh and speed_basis');
  return { start, points, speed_kmh, speed_basis, model, run, units: args.units ? { ...link?.units, ...args.units } : link?.units,
    schedule, routeControlled: link?.routeControlled, wing: changed ? undefined : link?.wing,
    legSpeeds: changed ? undefined : schedule?.legSpeeds.map(scheduleKmh) ?? link?.routeLegSpeeds ?? undefined,
    dwellS: changed ? undefined : schedule?.launchDwellS || link?.routeLaunchDwellS || undefined };
}
