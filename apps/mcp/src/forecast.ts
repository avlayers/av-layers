import {
  ApiClient, classifyForecastDays, launchTileHours, pointCardValues, type PointFrame, dayStars, daytime, expectedDaylight, lateRun, localMs, pointHourStars,
  resolveAutoBuild, runCycle, siteDay, wholeStars, zoneClock, type PinnedBuild
} from '@av/client';
import { ALL_GOOD } from '@av/client/launch-fit';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { withinGeographicBounds } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { PRODUCTS } from '@av/contracts/models';
import { DEFAULT_MODEL } from '@av/contracts/model-options';
import { renderedFrames, type CatalogModelEntry, type ModelId } from '@av/contracts/publication';
import { applied, cause, daysRanked, dayWindows, GROUND_GAP_M, hourOf, judgeHour, localTime, reading, round, lowVisibility, rulesOf, WINDOWS, withReason, type Goal, type Hour, type LaunchSite, type Rules } from './hours.ts';
import { launchTileAt } from '@av/contracts/launch-file';
import { AskError, askedDates, pastDays, pastModel } from './history.ts';
import { directions, launchAt, spot, spotOf, type LaunchAt, type NearLaunch } from './launches.ts';
import { overnightRain } from './rain.ts';
import { ATTRIBUTION } from './resolve.ts';
import { UpstreamLimitError, type KeptBuild, type LaunchClient } from './upstream.ts';

/** What the app shows as its Lift field: Auto ranks models by these, so a tool picks the model the app would. */
export const LIFT_LAYERS: readonly LayerId[] = ['usable-lift-agl', 'usable-lift-msl'];
/** Never assessed. `launch-fit` leaves the list where the launch's facing is known; `compare` assesses model agreement and run change. */
export const NOT_ASSESSED = ['launch-fit', 'model-agreement', 'run-change', 'true-terrain', 'foehn', 'lee', 'wave', 'wind-shear-aloft', 'valley-wind', 'airspace'] as const;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PRODUCT = new Map(PRODUCTS.map(product => [product.modelId, product]));

export type Api = Pick<ApiClient, 'catalog' | 'latest' | 'run' | 'sample' | 'pointSeries' | 'profile'>;
export interface Place { readonly lat: number; readonly lon: number }
/** `point` reads kept runs' launch files for past days. */
type PointApi = Api & Pick<LaunchClient, 'launchTile' | 'keptRuns' | 'keptRun'>;
export interface Options { readonly appOrigin: string; readonly now: () => number; readonly signal: AbortSignal }

/** Which run an answer read, how old its data is, when the next one starts, and the model's ground height at the place. */
export function basis(build: PinnedBuild, now: number, groundM: number | null = null) {
  const { manifest } = build, product = PRODUCT.get(manifest.model);
  // A nested model's data is as old as its forcing run (`runCycle`); lateness counts from its own cycle, as the app does.
  const dataMs = Date.parse(runCycle(manifest)), cycleMs = Date.parse(manifest.cycle), hours = product?.forecast.cycleHoursUtc ?? [];
  let next: number | null = null;
  for (let day = 0; day < 3 && next === null; day++) {
    const midnight = Date.UTC(new Date(cycleMs).getUTCFullYear(), new Date(cycleMs).getUTCMonth(), new Date(cycleMs).getUTCDate() + day);
    next = hours.map(hour => midnight + hour * 3_600_000).find(ms => ms > cycleMs) ?? null;
  }
  return {
    model: manifest.model,
    model_label: product?.label ?? manifest.model,
    forced_by: product?.forcingModel ?? null,
    grid_km: product ? Math.round(product.nominalDxMeters / 100) / 10 : null,
    cycle_utc: new Date(dataMs).toISOString(),
    age_hours: Math.round((now - dataMs) / 360_000) / 10,
    late: lateRun(manifest.model, manifest.cycle, now),
    next_run_cycle_utc: next === null ? null : new Date(next).toISOString(),
    model_ground_m: round(groundM),
    attribution: product?.attribution ?? null
  };
}

/** A pinned map link only when the app can land on the exact hour. */
export function appLink(origin: string, build: PinnedBuild, place: Place, validTime: string) {
  const { model, buildId: run } = build.manifest;
  if (!renderedFrames(build.manifest).some(frame => frame.validTime === validTime)) return {};
  const params = new URLSearchParams({ model, ref: 'agl', lat: place.lat.toFixed(4), lon: place.lon.toFixed(4), z: '10', run, t: validTime,
    site: `${place.lat.toFixed(5)},${place.lon.toFixed(5)}` });
  return { app_url: `${origin}/?${params}` };
}

/** A day in one line per fact, to compare places before reading hours. Hours already past are left out. */
function summary(listed: readonly Hour[], outlookDay: boolean, kept = false) {
  const hours = listed.filter(hour => !hour.past);
  const max = (pick: (hour: Hour) => number | null | undefined) => hours.reduce<number | null>((best, hour) => { const v = pick(hour); return v != null && (best === null || v > best) ? v : best; }, null);
  const union = (pick: (hour: Hour) => readonly string[]) => [...new Set(hours.flatMap(pick))];
  const times = (keep: (hour: Hour) => boolean) => hours.filter(keep).flatMap(hour => hour.local_time ?? []);
  // Each id with its hours, left out when none fired, like an empty list.
  const byId = (key: string, pick: (hour: Hour) => readonly string[]) => {
    const ids = union(pick);
    return ids.length ? { [key]: Object.fromEntries(ids.map(id => [id, times(hour => pick(hour).includes(id))])) } : {};
  };
  return {
    // Hours rated hazard have no stars, so a "hazard" day still shows its window here; rounded like the day's stars.
    stars_by_hour: Object.fromEntries(hours.flatMap(hour => hour.stars === null || hour.local_time === null ? [] : [[hour.local_time, outlookDay ? wholeStars(hour.stars) : hour.stars]])),
    clear_hours: times(hour => hour.checked === 'clear' && !hour.dark),
    unchecked_hours: times(hour => hour.checked === 'unknown'),
    warning_hours: times(hour => hour.checked === 'warning'),
    low_cloud_hours: times(hour => hour.low_cloud === true),
    // A kept run's launch file holds no cloud regime or capping: unknown, not none.
    ...kept ? {} : { cu_hours: times(hour => hour.cloud_regime === 'Cu'), od_hours: times(hour => hour.cloud_regime === 'OD'), cloud_capped_hours: times(hour => hour.cloud_capped === true) },
    ...reading('max_cloud_total_pct', max(hour => hour.cloud_total_pct)),
    ...reading('max_cloud_low_pct', max(hour => hour.cloud_low_pct)),
    ...reading('max_cloud_mid_pct', max(hour => hour.cloud_mid_pct)),
    ...reading('max_cloud_high_pct', max(hour => hour.cloud_high_pct)),
    ...reading('max_cape_jkg', max(hour => hour.cape_jkg)),
    ...reading('max_bl_convergence_mps', max(hour => hour.bl_convergence_mps)),
    ...byId('hazard_hours', hour => hour.hazards),
    ...byId('caution_hours', hour => hour.cautions ?? []),
    ...byId('advisory_hours', hour => hour.advisories),
    max_storm_level: max(hour => hour.storm_level ?? null),
    max_wind_10m_mps: max(hour => hour.wind_10m.mps),
    max_gust_mps: max(hour => hour.wind_10m.gust_mps),
    max_wind_750m_mps: max(hour => hour.wind_750m_above_model_ground?.mps ?? null),
    max_lift_top_msl_m: max(hour => hour.lift_top_msl_m),
    max_climb_mps: max(hour => hour.climb_mps),
    ...kept ? {} : { max_temp_c: max(hour => hour.temp_c) }
  };
}

export const today = (now: number, timeZone: string) => zoneClock(now, timeZone)?.day ?? new Date(now).toISOString().slice(0, 10);
export const weekday = (day: string) => WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]!;

/** The build `model` names, at `run` when given. */
export const pinnedBuild = (api: Api, model: ModelId, run: string | undefined, signal: AbortSignal) =>
  run ? api.run(model, run, { signal }) : api.latest(model, { signal });

/** Whether `model`'s domain holds the place. */
export const covers = (model: ModelId, place: Place) => { const product = PRODUCT.get(model); return !product || withinGeographicBounds(place.lat, place.lon, product.bounds); };

/** The frames of `date` a run maps hourly or has as outlook points, as the `point` tool sorts them, with their times; `tail` holds a map day's three-hourly points past the hourly map. */
export function dayFrames({ manifest }: PinnedBuild, date: string, timeZone: string) {
  const mapped = new Set(renderedFrames(manifest).map(frame => frame.id));
  const day = classifyForecastDays(manifest.frames, index => mapped.has(manifest.frames[index]!.id), timeZone).find(row => row.day === date);
  const timed = (list: readonly number[]) => new Map(list.map(at => [at, Date.parse(manifest.frames[at]!.validTime)]));
  if (!day || day.kind === 'dropped') return null;
  return day.kind === 'map' ? { kind: day.kind, frames: timed(day.map), tail: timed(day.tail) } : { kind: day.kind, frames: timed([...day.map, ...day.tail]), tail: timed([]) };
}

/**
 * Auto's pick for one local day, the way the app picks for a time: at 18:00, else 13:00 when no model's map reaches 18:00.
 * Past every hourly map, the global model's outlook points reaching 13:00. Reads are shared across days.
 * Days `together` are to be compared, so one model gives them all: the pick for the last of them that is mapped to 18:00, for each it maps to 13:00.
 */
export function autoPicker(api: Api, place: Place, signal: AbortSignal, now: () => number, together: readonly string[] = []) {
  let catalog: Promise<CatalogModelEntry[]> | null = null;
  const latest = new Map<string, Promise<PinnedBuild>>(), samples = new Map<string, ReturnType<Api['sample']>>();
  const cached: Pick<ApiClient, 'catalog' | 'latest' | 'sample'> = {
    catalog: options => catalog ??= api.catalog(options),
    latest: (model, options) => {
      let pending = latest.get(model);
      if (!pending) latest.set(model, pending = api.latest(model, options));
      return pending;
    },
    sample: (build, request) => {
      const key = `${build.manifest.buildId}:${JSON.stringify(request, (name, field: unknown) => name === 'signal' ? undefined : field)}`;
      let pending = samples.get(key);
      if (!pending) samples.set(key, pending = api.sample(build, request));
      return pending;
    }
  };
  const at = async (day: string, minute: number, timeZone: string) => (await resolveAutoBuild(cached, { ...place, validTimeMs: localMs(day, minute, timeZone), now, layers: LIFT_LAYERS, signal }))?.build;
  let shared: Promise<PinnedBuild | null> | null = null;
  const forAll = async (timeZone: string) => {
    for (const day of together.toReversed()) { const build = await at(day, 18 * 60, timeZone); if (build) return build; }
    return null;
  };
  return async (day: string, timeZone: string): Promise<PinnedBuild | null> => {
    const one = together.length > 1 ? await (shared ??= forAll(timeZone)) : null;
    const held = one && dayFrames(one, day, timeZone);
    if (held?.kind === 'map' && Math.max(...held.frames.values()) >= localMs(day, 13 * 60, timeZone)) return one;
    for (const minute of [18 * 60, 13 * 60]) {
      const build = await at(day, minute, timeZone);
      if (build) return build;
    }
    const global = await cached.latest(DEFAULT_MODEL, { signal });
    return Date.parse(global.manifest.frames.at(-1)?.validTime ?? '') >= localMs(day, 13 * 60, timeZone) ? global : null;
  };
}

export interface PointRequest extends Place {
  /** Site-local first day, YYYY-MM-DD; today there when absent. */
  readonly date?: string;
  readonly days?: number;
  /** Hours for one day or with the night, summaries for more, unless said. */
  readonly detail?: 'hours' | 'day';
  /** Lists the hours of the night too. */
  readonly include_night?: boolean;
  readonly model?: ModelId | 'auto';
  readonly run?: string;
  /** Past or coming days as the run made this many days before each gave them, from the kept runs. */
  readonly issued_days_before?: number;
  readonly goal?: Goal;
  readonly limits?: Rules['limits'];
  readonly between?: Rules['between'];
  /** The height of a launch, summit or field; the catalogue's, else the model's ground, when absent. */
  readonly launch_altitude_msl_m?: number;
}

/** From 18:00, the evening before a flying day. */
const EVENING_MS = 6 * 3_600_000;
/** The site catalogue is static and usually warm: once the forecast is in hand, an answer waits this long for it. */
export const LOOKUP_MS = 1_500;
/** What several days show of a window. */
const BRIEF = ['from', 'to', 'best_hour', 'stars', 'launch_fit', 'wind_10m', 'max_lift_above_launch_m', 'cross_hours', 'gusty_hours', 'cautions', 'advisories', 'low_cloud', 'min_visibility_m', 'hour_after'];

/** The launch check's facts at a place: a catalogued launch, or the place itself on the model's ground. */
export function siteAt(found: LaunchAt | null, { launch_altitude_msl_m: given, limits }: Pick<PointRequest, 'launch_altitude_msl_m' | 'limits'>, groundM: number | null) {
  const launch = found?.launch ?? null, altitude = given ?? (launch ? launch.altitude : found ? groundM ?? undefined : undefined);
  // Asked about one launch, the pilot's own directions outrank its facing guessed from the terrain, or none at all where it takes any wind. Over find's many launches they are only a filter.
  const wind = (launch?.windEstimated || launch?.wind === ALL_GOOD) && limits?.wind_from_deg !== undefined ? undefined : launch?.wind;
  const site: LaunchSite = { ...(wind ? { wind, ...(launch!.windEstimated ? { windEstimated: true } : {}) } : {}), ...(altitude === undefined ? {} : { altitude }) };
  // At a place of no known launch the model's ground is the place: what a higher launch would have is not known, and said.
  return { site, uncertain: altitude === undefined || groundM === null || Math.abs(groundM - altitude) > GROUND_GAP_M,
    height: given !== undefined ? 'given' : altitude === undefined ? 'not_checked' : launch ? 'catalogue' : 'model_ground',
    direction: wind ? launch!.windEstimated ? 'estimated_from_terrain' : 'checked' : limits?.wind_from_deg !== undefined ? 'your_directions' : 'not_checked' };
}

/** What a kept run's launch file does not hold, so a past day has none of it: unknown, not absent. */
const NOT_KEPT_FIELDS = ['cloud_total_pct', 'cloud_mid_pct', 'cloud_high_pct', 'cloud_regime', 'cloud_capped', 'cu_hours', 'od_hours', 'cloud_capped_hours', 'bl_convergence_mps', 'temp_c', 'max_temp_c', 'wind_low_band_peak', 'wind_climb_band_peak', 'column'] as const;

/** Past days at a named launch: each day's kept run, as find chooses it, read from its launch file alone. */
async function keptDays(api: PointApi, request: PointRequest, place: Place, found: LaunchAt, dates: readonly string[], timeZone: string, signal: AbortSignal) {
  const launch = found.launch!, issued = request.issued_days_before ?? 0, asked = request.model && request.model !== 'auto' ? request.model : null;
  const chosen = asked ? null : await pastModel(api, place, [launch], dates, timeZone, issued, signal);
  const model = asked ?? chosen!.model;
  if (!covers(model, launch)) return { model, reason: 'not_covered' as const, keptSince: null, rows: dates.map(date => ({ date, kind: 'not_covered' as const })) };
  if (request.run) {
    // A run find named: every asked day from it, where it reaches.
    // A run made during a day speaks for it from its first hour, as find reads it; one made after 20:00 not at all.
    const build = await api.keptRun(model, request.run, signal), made = build ? Date.parse(build.manifest.createdAt) : NaN;
    return { model, reason: 'asked_run' as const, keptSince: null, rows: dates.map(date => {
      if (!build) return { date, kind: 'not_kept' as const };
      if (made >= localMs(date, 20 * 60, timeZone)) return { date, kind: 'no_run' as const };
      return made > localMs(date, 8 * 60, timeZone) ? { date, kind: 'kept' as const, build, hourlyFrom: Math.ceil(made / 3_600_000) * 3_600_000 } : { date, kind: 'kept' as const, build };
    }) };
  }
  const list = chosen?.list ?? await api.keptRuns(model, signal).catch(() => { signal.throwIfAborted(); return null; });
  const { keptSince, days } = await pastDays(api, model, list, dates, timeZone, signal, issued);
  return { model, reason: asked ? 'asked_model' as const : chosen!.reason, keptSince, rows: days };
}

/** A kept run's hours at `launch` from its launch file, with the 750 m wind it holds; null when the file has none of it. */
async function keptHours(api: PointApi, build: KeptBuild, launch: Place, signal: AbortSignal) {
  const { x, y } = launchTileAt(launch.lat, launch.lon), tile = await api.launchTile(build, x, y, signal);
  // Not ready means the API cannot tell yet: unread, not missing.
  if (tile === 'not-ready') throw new Error('kept launch file not ready');
  if (typeof tile === 'string') return null;
  const index = Array.from({ length: tile.latE5.length }, (_, i) => spot(tile.latE5[i]!, tile.lonE5[i]!)).indexOf(spotOf(launch));
  if (index < 0) return null;
  const hours = launchTileHours(tile, index, build);
  return { frames: hours.map(hour => hour.frame as PointFrame), aloft: new Map(hours.map(hour => [hour.frame.id, hour.aloft])), groundM: Number.isNaN(tile.groundM[index]!) ? null : tile.groundM[index]! };
}

/** The `point` tool: each asked day at a place, from Auto's model for that day or the one asked for; past days from the kept runs at a named launch. */
export async function pointForecast(api: Api | PointApi, request: PointRequest, options: Options) {
  const place = { lat: request.lat, lon: request.lon }, now = options.now();
  const zone = resolveSiteTimeZone(place.lat, place.lon), timeZone = zone.timeZone, localToday = today(now, timeZone);
  const { dates, past } = askedDates({ ...request, days: request.days ?? (request.include_night && (request.date ?? localToday) >= localToday ? 2 : undefined) }, localToday, 3);
  const count = dates.length;
  if (past && !('keptRun' in api)) throw new AskError('Past days take one place a call: ask point with its lat and lon');

  const rules = rulesOf(request);
  const asked = request.model && request.model !== 'auto' ? request.model : null, outside = !past && !!asked && !covers(asked, place);
  const lookup: Promise<LaunchAt | null> = !outside ? launchAt(options.appOrigin, place, options.signal).catch(() => null) : Promise.resolve(null);
  // Past days are kept at named launches only: without one there, nothing is read.
  const at = past ? await lookup : null, kept = past && at?.launch ? await keptDays(api as PointApi, request, place, at, dates, timeZone, options.signal) : null;
  const fixed = !past && asked && !outside ? await pinnedBuild(api, asked, request.run, options.signal) : null;
  const pick = asked || past ? null : autoPicker(api, place, options.signal, options.now, rules.xc ? dates : []);
  const builds = new Map<string, PinnedBuild>(), byDate = new Map<string, PinnedBuild | null>(), pastRows = new Map(kept?.rows.map(row => [row.date, row]));
  const picked = await Promise.all(dates.map(date => past ? (pastRows.get(date)?.kind === 'kept' ? (pastRows.get(date) as { build: KeptBuild }).build : null) : outside ? null : fixed ?? pick!(date, timeZone)));
  for (const [index, build] of picked.entries()) {
    if (build) builds.set(build.manifest.buildId, build);
    byDate.set(dates[index]!, build);
  }
  // A past day's clock is the start of what its run could see: local midnight, or the run's first hour on a day it was made.
  const clockOf = (date: string) => { const row = pastRows.get(date); return !row ? now : 'hourlyFrom' in row && row.hourlyFrom !== undefined ? row.hourlyFrom : localMs(date, 0, timeZone); };
  // A failed read leaves its days unread, not the whole answer lost.
  const keptRead = new Map(past && at?.launch ? await Promise.all([...builds].map(async ([id, build]) => [id, await keptHours(api as PointApi, build as KeptBuild, at.launch!, options.signal).catch(error => {
    options.signal.throwIfAborted();
    if (error instanceof UpstreamLimitError) throw error;
    console.error('MCP kept launch file failed', String(error));
    return 'unread' as const;
  })] as const)) : []);
  const series = new Map(past ? [...keptRead].map(([id, read]) => [id, read && read !== 'unread' ? read.frames : []] as const) : await Promise.all([...builds].map(async ([id, build]) => {
    const loader = api.pointSeries(build, place, { terrain: false, visibility: true });
    // Only the asked days' hours, and the evenings before for the rain: a whole run is up to seven days of pages.
    const wanted = (ms: number) => byDate.get(today(ms, timeZone)) === build;
    const only = new Set(build.manifest.frames.filter(({ validTime }) => { const ms = Date.parse(validTime); return wanted(ms) || wanted(ms + EVENING_MS); }).map(frame => frame.id));
    if (!only.size) return [id, []] as const;
    try { return [id, (await loader.load('forecast', options.signal, { only })).frames] as const; } finally { loader.dispose(); }
  })));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const found = past ? at : await Promise.race([lookup, new Promise<null>(done => { timer = setTimeout(done, LOOKUP_MS, null); })]);
  clearTimeout(timer);
  const keptGround = (id: string) => { const own = keptRead.get(id); return own && own !== 'unread' ? own.groundM : null; };
  const groundOf = (id: string) => keptRead.has(id) ? keptGround(id) : series.get(id)?.find(frame => frame.profile?.modelTerrainM != null)?.profile?.modelTerrainM ?? null;
  const runs = Object.fromEntries([...builds].map(([id, build]) => [id, past ? { model: build.manifest.model, cycle: build.manifest.cycle, created: build.manifest.createdAt, model_ground_m: round(groundOf(id)), basis: 'forecast_not_observed' } : basis(build, now, groundOf(id))]));

  const days = await Promise.all(dates.map(async date => {
    const head = { date, weekday: weekday(date) }, build = byDate.get(date) ?? null, row = pastRows.get(date), now = clockOf(date);
    if (past && !at?.launch) return { ...head, kind: at ? 'not_kept' as const : 'unread' as const };
    if (row && row.kind !== 'kept') return { ...head, kind: row.kind };
    if (outside) return { ...head, kind: 'not_covered' as const };
    if (!build) return { ...head, kind: 'out_of_horizon' as const };
    const own = keptRead.get(build.manifest.buildId), aloft = own && own !== 'unread' ? own.aloft : undefined;
    if (own === 'unread') return { ...head, run: build.manifest.buildId, kind: 'unread' as const, unread_reason: 'read_failed' as const };
    if (past && !own) return { ...head, run: build.manifest.buildId, kind: 'not_kept' as const };
    const frames = series.get(build.manifest.buildId) ?? [];
    const mapIds = new Set(renderedFrames(build.manifest).map(frame => frame.id));
    const classified = classifyForecastDays(frames, index => mapIds.has(frames[index]!.id), timeZone).find(day => day.day === date);
    const base = { ...head, run: build.manifest.buildId, ...past ? {
      basis: 'forecast_not_observed' as const, lead_hours: Math.round((localMs(date, 13 * 60, timeZone) - Date.parse(build.manifest.cycle)) / 3_600_000),
      ...row && 'hourlyFrom' in row && row.hourlyFrom !== undefined ? { partial_day: true, hourly_from: localTime(row.hourlyFrom, timeZone) } : {}
    } : {} };
    if (!classified) return { ...base, kind: 'out_of_horizon' as const };
    if (classified.kind === 'dropped') return { ...base, kind: 'dropped' as const };
    // A run made during a past day gave nothing for the hours before it: they are not listed, rather than marked over.
    const from = row && 'hourlyFrom' in row ? row.hourlyFrom ?? -Infinity : -Infinity;
    const indices = [...classified.map, ...classified.tail].filter(index => Date.parse(frames[index]!.validTime) >= from).sort((a, b) => a - b);
    const figure = dayStars(indices.map(index => ({ validMs: Date.parse(frames[index]!.validTime), stars: pointHourStars(frames[index]!, build) })), timeZone);
    // Night hours decide nothing and would triple the answer: unless asked for, listed are daylight and the 06:00-21:00 the day's stars cover.
    const light = siteDay(date, timeZone, place);
    const listed = indices.filter(index => { const ms = Date.parse(frames[index]!.validTime); return light.daylight(ms) || daytime(ms, timeZone); });
    const cardOf = (frame: PointFrame) => aloft ? pointCardValues(frame, build, { aloft: aloft.get(frame.id) ?? null }) : undefined;
    const read = (index: number) => hourOf(frames[index]!, build, timeZone, mapIds.has(frames[index]!.id), now, cardOf(frames[index]!), !light.daylight(Date.parse(frames[index]!.validTime)));
    const { site, uncertain, height } = siteAt(found, request, groundOf(build.manifest.buildId)), mapped = classified.kind === 'map';
    const lastMapped = Math.max(...classified.map.map(index => Date.parse(frames[index]!.validTime))), over = light.sun !== null && light.sun.sunset <= now;
    // The hours find judges: in daylight and not over. On a map day, one past the hourly map opens no window.
    const judged = over ? [] : indices.flatMap(index => {
      const frame = frames[index]!, ms = Date.parse(frame.validTime), tail = mapped && !mapIds.has(frame.id);
      if (!light.daylight(ms) || ms + 3_600_000 <= now) return [];
      const hour = judgeHour(aloft ? { frame, aloft: aloft.get(frame.id) ?? null } : { frame }, build, { timeZone, now, mapped: mapped && !tail, rules, launch: site, uncertain });
      return [tail ? withReason(hour, { id: 'unchecked', kind: 'unchecked' }) : hour];
    });
    const windows = dayWindows(judged, { rules, uncertain, mapped, cutMs: light.daylight(lastMapped + 3_600_000) ? lastMapped : null });
    const reasons = new Map(judged.map(hour => [hour.validTime, [...new Set(hour.reasons.map(({ id }) => id))]]));
    const withHours = (request.detail ?? (count === 1 || request.include_night ? 'hours' : 'day')) === 'hours';
    const listing = (index: number) => { const ids = reasons.get(frames[index]!.validTime); return { ...read(index), ...(ids?.length ? { reasons: ids } : {}) }; };
    const hours = listed.map(read), night = request.include_night ? indices.filter(index => !listed.includes(index)).map(read) : null;
    const nightly = (checked: Hour['checked']) => night!.flatMap(hour => hour.checked === checked && !hour.past ? hour.local_time ?? [] : []);
    // Today, the stars of the hours not yet over, beside the whole day's.
    const ahead = indices.filter(index => Date.parse(frames[index]!.validTime) + 3_600_000 > now);
    const rated = ahead.some(index => daytime(Date.parse(frames[index]!.validTime), timeZone));
    const remaining = ahead.length === indices.length ? undefined : !rated ? 'none' as const
      : dayStars(ahead.map(index => ({ validMs: Date.parse(frames[index]!.validTime), stars: pointHourStars(frames[index]!, build) })), timeZone);
    const whole = (stars: typeof figure) => classified.kind === 'outlook' && typeof stars === 'number' ? wholeStars(stars) : stars;
    const linkHour = frames[listed.find(index => (zoneClock(Date.parse(frames[index]!.validTime), timeZone)?.minute ?? 0) >= 13 * 60) ?? listed[0] ?? indices[0]!]!;
    return {
      ...base,
      kind: classified.kind,
      stars: whole(figure),
      ...(remaining === undefined ? {} : { stars_rest_of_day: remaining === 'none' ? remaining : whole(remaining) }),
      partial: indices.filter(index => light.daylight(Date.parse(frames[index]!.validTime))).length < expectedDaylight(light, build),
      ...(light.sun ? { sunrise: localTime(light.sun.sunrise, timeZone), sunset: localTime(light.sun.sunset, timeZone) } : {}),
      ...(mapped ? {
        windows: windows.slice(0, WINDOWS).sort((a, b) => a.ms - b.ms).map(({ shown }) => withHours ? shown : Object.fromEntries(Object.entries(shown).filter(([key]) => BRIEF.includes(key)))),
        ...(windows.length > WINDOWS ? { more_windows: windows.length - WINDOWS } : {}),
        ...(windows[0]?.xc ? { xc: windows[0].xc } : {})
      } : {}),
      ...(!mapped && windows.length ? { early_look: windows[0]!.shown } : {}),
      ...(windows.length ? {} : { kept_out: cause(judged, over || !light.sun) }),
      ...(mapped ? { rain_before_sunrise: await overnightRain(api, build, frames, place, { from: localMs(date, 0, timeZone) - EVENING_MS, to: light.sun?.sunrise ?? localMs(date, 6 * 60, timeZone), timeZone, now, signal: options.signal }) } : {}),
      launch_height: height, ...(uncertain ? { launch_wind_uncertain: true } : {}),
      low_visibility_hours: judged.filter(lowVisibility).flatMap(({ hour }) => hour.local_time ?? []), ...(judged.length && judged.every(({ visibilityM }) => visibilityM === null) ? { visibility_unread: true } : {}),
      summary: summary(hours, classified.kind === 'outlook', past),
      ...(night ? { night_warning_hours: nightly('warning'), night_unchecked_hours: nightly('unknown') } : {}),
      ...(withHours ? { hours: (request.include_night ? indices : listed).map(listing) } : {}),
      ...past ? {} : appLink(options.appOrigin, build, place, linkHour.validTime)
    };
  }));

  const { direction } = siteAt(found, request, null);
  return {
    now_utc: new Date(now).toISOString(),
    place: { lat: place.lat, lon: place.lon, time_zone: timeZone, time_zone_is_utc_fallback: zone.isUtcFallback, today: localToday },
    goal: request.goal ?? 'soaring', ...applied(rules),
    ...past ? {
      basis: 'forecast_not_observed', ...request.issued_days_before && !request.run ? { issued_days_before: request.issued_days_before } : {},
      ...kept ? { model: kept.model, model_reason: kept.reason, kept_since: kept.keptSince, not_kept_fields: NOT_KEPT_FIELDS }
        : at ? { reason: 'past_days_kept_at_named_launches', ...at.nearest ? { nearest_launch: { ...named(at.nearest), distance_km: round(at.nearest.distanceKm, 1) } } : {} } : { reason: 'launch_lookup_failed' }
    } : {},
    ...(builds.size ? { launch: launchHead(found), launch_wind_direction: direction } : {}),
    runs,
    not_assessed: [...NOT_ASSESSED.filter(item => item !== 'launch-fit' || direction === 'your_directions' || direction === 'not_checked'), ...(rules.goal === 'wind' ? ['ridge-lift'] : [])],
    ...(found ? { attribution: ATTRIBUTION } : {}),
    ...(rules.xc ? daysRanked(days.flatMap(day => 'windows' in day ? [{ date: day.date, model: builds.get(day.run)!.manifest.model, xc: day.xc }] : [])) : {}),
    days
  };
}
const named = ({ name, region, country, lat, lon }: NearLaunch) => ({ name, region, country, lat, lon });
/** What the catalogue knows of the place, and what it could not say. */
function launchHead(found: LaunchAt | null) {
  if (!found) return { lookup_failed: true };
  const { launch, facingUnread, also, nearest } = found;
  if (!launch) return { none_within_100_m: true, ...(nearest ? { nearest: { ...named(nearest), distance_km: round(nearest.distanceKm, 1) } } : {}) };
  return { ...named(launch), altitude_msl_m: launch.altitude ?? null, ...(launch.wind ? { wind_directions: directions(launch) } : facingUnread ? { direction_unread: true } : { no_direction: true }),
    also_here: also.map(other => ({ name: other.name, ...(other.wind ? { good: directions(other).good } : {}) })) };
}

/** What every field and verdict of the answers means; the instructions point here. */
const GLOSSARY = {
  xc: 'Goal xc: the hours a flight could stay up, from a listed window on. The window says when to launch; good is the time to go far in: hours above 1 star that a flight from the window gets to, so weak air of two hours or more ends it; start and end also hold the weak hours. The run goes on when the wind at launch turns or drops, or the wind aloft only rules out taking off (see max_wind_750m), and ended_by says what ends it: daylight, a hazard, a limit, no lift, or hourly-forecast-ends (the data stops: the score is then a lower bound). score: the stars above 1, summed over the good hours, to compare days and launches; not a distance, and 0 is soarable but no day to go far. median_climb_mps is over the good hours. od_hours: hours of the run in which cumulus overdevelop. days_ranked: the best cross-country day first, on one model; today by what is left of it; days that score 0, are cut off, on an early look or on another model are left out: say why. A day cut off that already scores more than the first ranked is the better one so far: name it, and that its end is not read. No days_ranked: fewer than two mapped days to compare (always so for one asked day), or none of them whole and above 0: read each day\'s own xc. It is for the air at one place, not along the way.',
  stars: '0-5 in half stars: how good the hour is for thermal soaring (climb, top of lift, wind, cloud). Ridge soaring and calm student air need the wind, gust and climb figures instead.',
  day_stars: 'The best hour from 06:00 to 21:00 local, or "hazard" when any of those hours is a hazard hour: summary.stars_by_hour shows the window around it. A number can still have warning or caution hours (storm-ring and wind/gust cautions cap an hour without making it a hazard hour): always read summary.warning_hours, hazard_hours and caution_hours. An outlook day\'s stars are rounded to whole stars.',
  checked: 'clear: every check the star rating makes was made and no hazard fired; it is not "flyable" (that needs stars, wind and climb), advisories such as storm-risk can still apply, and the not_assessed items are outside it. warning: a hazard fired. unknown: a check could not be made (missing_checks), or the hour is an outlook hour.',
  reasons: 'Why an hour does not count. Past and dark hours are not judged and carry none, which is not a pass: only the hours in windows count. A hazard\'s or caution\'s own name; *-over-launch-limit, tailwind, light-tailwind and wind-aloft-from-behind from the launch check (28 km/h wind, 36 km/h gust, 35 km/h at 750 m); no-soarable-lift (no thermals to stay up in: not a verdict on a sled ride or ridge lift: goal mellow or wind); lift-below-launch; cloudbase-below-launch; above-mellow-limits; unchecked (something was not read); direction-not-known (goal wind, at a launch of unknown facing or one that takes any wind: ask which way the slope faces and give wind_from_deg and wind_to_deg). under-your-wind, over-your-*, wind-aloft-over-your-wind and -gust, wind-outside-your-directions, lift-under-your-minimum and outside-your-hours are the pilot\'s own limits, not hazards. no-forecast-in-your-hours: none of the asked hours could be judged: they are over, dark, past the run, or between an outlook day\'s three-hourly points (ask a wider span).',
  summary: 'Over the day\'s hours in daylight or from 06:00 to 21:00, not yet past: stars_by_hour (each rated hour\'s stars; hours rated hazard have none, warning hours such as storm-ring keep capped stars), clear_hours (checked clear in daylight, 0-star calm hours too), unchecked_hours, warning_hours, low_cloud_hours; hazard_hours, caution_hours and advisory_hours (each hazard, wind/gust caution or advisory and its hours); max_storm_level and the strongest or highest values (max_wind_750m_mps for a launch well above the model\'s ground).',
  dark: 'The sun is down at that clock time (present only when true): not for flying, whatever checked says, except from sunrise in the hour the sun rises in; clear_hours leaves it out. sunrise and sunset are the place\'s, left out when the local day does not hold a sunrise and then a sunset (far north or south, or a UTC fallback zone): go by dark. The summary covers daylight and 06:00-21:00; with include_night, night_warning_hours and night_unchecked_hours list the other hours a hazard fired in or a check could not be made; an hour not listed is not in that day\'s run, and a model that reaches further may have it.',
  temp_c: 'Air temperature near the model\'s ground (runs[].model_ground_m, or each day\'s with places), without wind chill. A launch well above that is usually colder, or warmer above an inversion: read column at its height.',
  basis: 'forecast_not_observed: a past day as a kept run forecast it, never what happened. kind not_kept: no kept run holds the day (before kept_since, or a launch not in the run\'s file, or not at a named launch); no_run: none was made in time for it; unread: it could not be read (unread_reason budget: ask fewer days or a smaller radius_km). lead_hours: from the run\'s cycle to 13:00 local that day; partial_day with hourly_from: a run made during the day, read from that hour. issued_days_before: each day as the run made that many days before gave it. top_launches (find over 3 days): the launches with a window on most days read, a 3 km cluster once.',
  not_kept_fields: 'Past point days come from the launch file alone, which keeps no cloud bands but low, no Cu, capping, convergence, temperature or band winds, and no column: these are unknown, not absent.',
  past: 'The hour is over (present only when true); the summary leaves it out. Today\'s stars cover the whole day; stars_rest_of_day covers the hours not yet over ("none" once 06:00-21:00 is over).',
  time_zone_is_utc_fallback: 'true: the place\'s time zone is unknown, so local_time and the 06:00-21:00 day are UTC; say so.',
  hazards: 'storm (storm_level 1 dry lightning, 2 thunderstorm, 3 thunderstorm with lightning), storm-nearby (a storm or showers within 15 km), storm-ring (a storm or showers within the 30 km ring), showers, rain (1 mm/h or more), gusts (50 km/h or more on v19 runs; 44 km/h on legacy runs), wind-low (38 km/h at 10 m or 50 km/h in the lowest 500 m, 60 km/h when shielded below a capping inversion), wind-aloft (50 km/h unshielded in the near-terrain band up to min(ridge + 500 m, max(usable top, ridge + 300 m)) or in the lower 1000 m above ridge, 45 km/h through the whole column, or 60 km/h when shielded below a capping inversion or at least 1000 m above both terrain and ridge in a deep climb). wind_low_band_peak and wind_climb_band_peak show supporting profile readings in the lowest 500 m or up to the shown lift top. The exact trigger height is unknown. Any one makes the hour a warning; softer wind and gust exceedances appear in cautions.',
  cautions: 'Sub-hazard wind and gust warnings (including sub-hazard wind or 36-49.9 km/h gusts accompanying another hazard; present only when at least one fired): gusts (36 to under 50 km/h), wind-low (lowest 500 m capping stars to 1 star, reaching the 36-45 km/h gale caution, or 50-59 km/h shielded below a capping inversion), wind-aloft (ridge or climb wind capping stars to 1 star, reaching the 36-45 km/h gale caution, or 50-59 km/h shielded below a capping inversion or at least 1000 m above both terrain and ridge in a deep climb). Always pass cautions on alongside hazards.',
  advisories: 'unstable (lively air), storm-risk (deep convection possible here this hour; always pass it on), wet (light rain).',
  cloud_regime: 'Cu means cumulus, OD means overdevelopment and takes precedence. cu_hours and od_hours list their local times. cloud_capped and cloud_capped_hours independently flag cloud limiting thermal growth. Missing flags give no evidence of clear sky.',
  cloud_total_pct: 'Total cloud cover rounded to whole percent. cloud_low_pct, cloud_mid_pct and cloud_high_pct give cover by band. Bands can overlap. The low_cloud warning is separate.',
  cape_jkg: 'Convective available potential energy in J/kg.',
  bl_convergence_mps: 'Boundary-layer vertical motion from convergence in m/s, positive up and negative down. The daily max is the highest signed value. All max fields use available hours still ahead or in progress. Missing readings are unknown. Measured zeros are retained.',
  visibility_m: 'Shown under 5 km; under 1500 m is fog, or heavy rain or snow.',
  storm_bolts: 'area: the map\'s storm bolts in the circle. none only when every hour ahead was read in full with no bolt: say "no storm bolts in the model", never "no storms". not_known: part of the circle or the day was not read. Read skill with it.',
  convergence_lines: 'area: the map\'s Convergence lines (experimental), lines of rising air in the model traced at levels_mps; on grids up to 12 km and in daylight only. not_evaluated: most of the circle is stable, shallow or showery air, where the model judges no convergence; not_known: not read. Neither is "no lines".',
  read_share: 'area: share of the circle read that hour; below 1, the rest (unread or outside the model, see coverage_share) is unknown.',
  coverage_share: 'area: share of the circle inside the model; the rest is unknown.',
  ring_resolution_km: 'area: cells this wide make rings and distances under it uncertain by about one cell.',
  no_hours_left: 'area: every hour of the day asked is past; ask for the next day, or pass include_night for tonight.',
  wet_at_start: 'area: the sector is already wet at the first hour ahead, so its rain began earlier; wet_to_end: still wet at the last hour read.',
  hours_checked: 'area: the daylight hours ahead whose Convergence lines were looked for; partly_evaluated_hours: those with under 80 % of the circle evaluated.',
  before_run: 'area: hours ahead before the run\'s first map, and after_run hours after its last: not read, so a none beside them is not_known.',
  rain_before_sunrise: 'Rain and snow from 18:00 the evening before to sunrise (06:00 where there is none), as forecast, not measured; rain after it is in the hours. mm: the whole night was read. mm_partial with hours_not_read: some was not, so 0 is not a dry night. from_run: an earlier run of the same model gave the hours before this run starts.',
  low_cloud: 'A low cloud deck over the model\'s ground; it may be valley stratus below a high launch, or cloud on the hill.',
  limit: 'The factor that capped the hour\'s stars: night; no-thermals; cloud-too-low (cloudbase too low to soar); climb (weak); height (low top of lift); strong-thermals (rough for students); wind-aloft; gusts; storms (deep convection); spreading-out (cumulus spreading into overcast); rain; low-cloud; hazard-data-missing; storm-nearby; storm; showers; wind-low.',
  missing_checks: 'gust, rain, cape, storm, reason, wind-profile: inputs that were missing; rating: the hour has no star rating; storm-neighbourhood: the search for storms and showers around the point was cut short at the model\'s edge; launch-gust: an outlook hour has no gust check.',
  wind_10m: 'Wind 10 m above the model\'s ground, from_deg where it blows from. gust_mps is the strongest gust over the gust_window_h hours up to the hour (0: at the hour), at least the mean wind.',
  wind_750m_above_model_ground: 'Wind 750 m above the model\'s ground.',
  lift_top_msl_m: 'The usable ceiling above sea level: the top of usable thermals or the cloudbase, whichever is lower (ceiling_is_cloudbase). At or below a launch\'s elevation, thermals do not reach that launch and the hour\'s stars and climb do not apply there. dry_top_msl_m is the dry thermal top when cloudbase caps it.',
  lift_top_above_model_ground_m: 'The same ceiling above the model\'s ground, about runs[].model_ground_m (column: basis.model_ground_m; places: each day\'s), the nearest model cell\'s height. Above a real launch it is lift_top_msl_m minus the launch\'s elevation.',
  climb_mps: 'Peak climb in a thermal core after a glider\'s 1.2 m/s sink; average climbs are lower.',
  rain_mm_h: 'Mean precipitation rate, snow included, over the rain_window_h hours up to the hour (0: at the hour).',
  no_lift: 'No usable thermals this hour (present only when true).',
  sheared: 'Thermals are weak for the wind shear in the lifting layer and get torn up (present only when true).',
  runs: 'Each run\'s model, grid, cycle_utc and age_hours (for a nested regional model, of the global run feeding it), late (older than the model usually is, counted from its own cycle), next_run_cycle_utc (the next run appears hours later, a day later for nested regional runs) and model_ground_m.',
  kinds: 'map: hourly map day. not_covered: the asked model\'s domain does not hold the place. outlook: past every hourly map, 3-hourly global-model points with no launch gust check. dropped: too few daytime hours to rate. past: before today at the place. out_of_horizon: past the run\'s last hour. column: outside_run (time not in the run), no_hours_in_run.',
  find: 'Each day\'s groups rank the named launches of one run; a second group, on the coarser global model, holds launches the regional run does not reach or could not give: never compare ranks across groups. newer_run_available: the newest run has no launch file yet, so an earlier one was read. launches_without_direction are not ranked: closed sites are among them, and with goal wind the launches that take any wind, such as tow fields. launches_unread could not be read: say so. reason no_launch_with_known_direction: none can be checked against the wind; use point and ask which way the launch faces. also_within_3_km: up to five other launches there with a window, and where their wind should blow from. Without altitude_msl_m the launch\'s height is unknown: lift and cloudbase were not checked against it.',
  places: 'Several places, each its own forecast in the order asked, not ranked. Each day has its model_ground_m. same_model_cell_as: both places read one model cell that day: stars and wind aloft are the same data, and small differences in climb and 10 m wind are only interpolation. Lift can differ with the ground\'s height, and windows and reasons with each launch\'s height and facing: those differences count. Days with a different run are another model\'s: do not compare them closely. unread: time, request_limit or failed: ask for that place alone. With detail hours only the hours in between are listed; windows keep to them too, the summary is the whole day\'s.',
  windows: 'Runs of daylight hours that count: every check made, no hazard, wind the launch takes, cloudbase above it, the pilot\'s limits kept and, for soaring, stars above 0 and lift above launch; for mellow, no caution, storm-risk or rain, wind under 15 km/h, gusts under 20, climb under 1.2 m/s, and with launch_wind_uncertain the 750 m wind under 15 too; for wind, a known facing and at least min_wind_kmh, no stars or lift needed: the wind fits the slope, whether it carries a wing is not rated. from and to are the first and last hour that count: to 15:00 means until 16:00, or sunset if sooner. Times are the asked place\'s (own_time_zone: the launch\'s, when it differs); sunset is the launch\'s. hour_before and hour_after say what ends it (hourly-forecast-ends: the data stops, not the flying); without them the daylight, the run\'s start or the present hour does. The best two are listed, more_windows counts the rest; launches_with_window counts launches (on an early_look day, those with a usable three-hourly point). stars is the window\'s best; best_hour is the hour with most stars, then climb (mellow: least gusts; wind: steadiest), and launch_fit and from_deg are that hour\'s; hours under 1500 m of visibility count for none of these when the window has clearer ones; max_ and min_ values are the whole window\'s. cross_hours: wind from the side of the launch. gusty_hours: gusts of 30 km/h or more. min_cloudbase_above_launch_m: the lowest cumulus base; the real one can be a few hundred metres lower. min_visibility_m: shown under 5 km.',
  launch: 'In point: the catalogued launch within 100 m of the coordinates, whose facing and height the windows use. no_direction: the catalogue gives none, so any wind direction counted; it may be closed: say so before any window. direction_unread or lookup_failed: the facing (and height) could not be read: call again. none_within_100_m: only the wind\'s strength was judged; if nearest is the pilot\'s launch, call again with its coordinates. also_here: others at the spot, which the windows are not for. launch_wind_direction: checked, estimated_from_terrain (a guess: ask), your_directions (only limits.wind_from_deg to wind_to_deg; in point they replace a guessed facing or one that takes any wind, in find they are one more filter over every launch), not_checked. launch_height, what lift and cloudbase were compared with: given, catalogue, model_ground (the place itself, wrong for a summit or a launch on a slope) or not_checked.',
  rank: 'The two best hours\' stars (mellow: up to 4 hours that are not foggy, and light wind; wind: the same hours, and steady wind), half a star less for each of: a wind from the side, gusts from 30 km/h or an estimated facing at the best hour or for half the window, uncertain launch wind, a caution, an advisory, low cloud, low visibility, a hazard right before or after, under 300 m of lift (mellow and wind: of cloudbase) above launch.',
  launch_hours: 'hazard_hours, caution_hours, advisory_hours, low_cloud_hours and low_visibility_hours (under 5 km; visibility_unread: the model gave none, so fog is unknown) cover the launch\'s remaining daylight, window or not; unchecked_hours could not be checked. partial_day: the run covers only part of the daylight hourly; hours after hourly_until were not checked, so empty lists do not clear them: say so. Where the run has three-hourly points there, they open no window but their hazards are listed.',
  resolve: 'altitude_msl_m: the launch\'s height from the site catalogue; left out when unknown: ask the pilot. distance_km: from the asked point. launches_in_radius: how many launches are within radius_km; candidates shows the 8 nearest (truncated: more exist). nearest_launch: the nearest launch with a known facing when none is within radius_km, left out when none is in the 3 nearest site tiles; it can be far away: give its distance. The same hill can be listed twice from two catalogues with different facings: say so.',
  launch_fit: 'The wind against the launch\'s facing, as the app\'s map marks it: on; cross (from the side); gusty (straight on, gusts from 30 km/h); estimated (straight on, if the facing guessed from terrain is right); calm (under 6 km/h); any-direction; not_checked (no facing known: only the wind\'s strength was judged, not the lee). wind_directions lists where the wind may blow from: good and possible sectors; estimated_from_terrain: guessed from the slope, not surveyed; in resolve, not_available: the catalogue gives none (closed, or no data), not_read: its tile could not be read in time. Without good sectors, ask the pilot which way the launch faces.',
  kept_out: 'What ruled out most midday hours (reasons): in point the day\'s commonest, in find the launches without a window by theirs: a hazard, the app\'s launch limits (wind-over-launch-limit from 28 km/h, gusts-over-launch-limit from 36, wind-aloft-over-launch-limit from 35 at 750 m, wind-aloft-from-behind from 20 over the crest), tailwind, light-tailwind (a light breeze from behind, not strong wind), unchecked, lift (no-soarable-lift, lift-below-launch), cloudbase-below-launch (cumulus base at or under launch: likely in cloud), for mellow a caution, storm-risk, wet or above-mellow-limits (wind, gust or climb), or no-daylight-left. launches_with_hazard_hours counts launches with any hour of each hazard or of storm-risk, window or not. closest_hour: the least bad hour when no launch has a window; it is not a window.',
  launch_wind_uncertain: 'The model\'s ground is over 300 m from the launch\'s height, or a height is unknown, so wind_10m may not be the launch\'s wind, in strength or direction: read column with launch_msl_m.',
  early_look: 'A day past the hourly map: its best three-hourly point, in whole stars. missing_checks names what was not checked there: always launch-gust, and climb or lift-top where unread.',
  not_ready: 'No run has a launch file for the day yet: try later, or use point.',
  unread: 'The day\'s launches could not be read: try again, or use point.',
  column: 'Rows by wind_fields per wind_heights_agl_m (above the model\'s ground; null above the top or across a gap; from the 10 m wind below lowest_level_agl_m). inversions by inversion_fields: at most the 2 lowest and the lowest strong, 0 none; rises of 0.3 °C or more between levels; strong: 1 °C at 0.2 °C/100 m. On pressure levels (basis.vertical) they are coarse and flicker: read the trend. Layers thinner than level_spacing_m are unseen. inversion_breaks: up to 2 layers strong 2 valid hours running and topping 200 m or more above ground, by break_fields; 0: none held; first_hour_gone null: still there. Free-air wind and temp_c: no slope flow, lee or 2 m cold; no gusts aloft, tow verdict, icing. no_thermals: no dry reach. A lowest freezing crossing can jump in near-0 °C air. shear_mps absent: a height unread. not_in_run: hours the run lacks.',
  compare: 'agreement counts independent model families (ICON: icon, icon-eu, icon-ch1, icon-ch2 and the WRFs they force; FV3: gfs, rrfs, wrf-va-1km; GEM: hrdps), where the app\'s Models view counts forcing models. agree_window: on its agreed_hours two families or more have a window by point\'s rule, checked, with wind checked at the launch height, stars within 1.5, clear of any hazard or storm-risk; one no model holding its hours lacks, from the first model window to 3 h after the last, is in shared_hazards (its hours and the families that show it); agreeing_cores names the families that voted. agree_no_window: no window in any model, every hour checked. models[]: each model\'s windows and hazard_hours; a wind-unchecked model\'s windows leave wind out. A late (stale) model never makes agreement, and its hazard stops one. split: differ names what (window, hazard, stars, gust, wind_direction at 10m or bl, lift_top). one_core and not_judged (reason) are not agreement. A model whose ground is over 300 m from the launch height (reference_height_m) has wind unchecked: its wind never votes. unread_models: not read, or hours missing; a finer one stops its family voting. trend: the reference model\'s runs at least 6 h apart, kept 48 h, judged as point judges them; steady (consistent runs, not accuracy), better, worse (a new hazard, a lost or shrunk window, fewer stars; stars count for soaring and xc only), shifting, or not_compared (reason); changes lists what moved (window spans was and now, hazard hours was_hours and hours, no_window_reason, stars, gust, wind_direction; unmarked: oldest to newest run; from_run and to_run mark a step through the middle run).',
  not_assessed: 'Never part of any check. launch-fit: the wind against the launch\'s facing (not where a facing is known). sheared-climb: whether wind shear tears the climb up (point shows sheared). ridge-lift: soaring in wind blowing up the slope. model-agreement and run-change: other models and earlier runs (compare reads them). true-terrain: real launch and ridge heights (the model\'s ground is smoothed). foehn, lee, wave, valley-wind: local terrain-driven flows. wind-shear-aloft: shear above the lifting layer is part of no check; column gives the number. airspace: airspace limits.',
  partial: 'The run covers fewer daylight hours of the day than usual, so its stars cover part of it.',
  route: 'A line flown at speed_kmh, each sample read at the hour the pilot arrives. speed_basis still_air: the boundary-layer mean wind is applied, so arrivals into a headwind may be later than given. wind_blocks: the wind, head or cross, allows under about 4 km/h along the course at that average, not that the wing cannot penetrate; the stop gives that wind, which a leg\'s mean can hide. ground_average: the wind is already in the speed. Storms are read at arrival only, not behind the pilot. Ground is the model\'s (basis.ground model; terrain_unseen on grids over 3 km), so the app view the link opens, on real terrain, can name a lower crux.',
  route_verdict: 'The worst first: hazard, parent_hazard (the forcing model warns), no_lift, low_lift_top (lift top under 500 m above the model\'s ground; negative where that ground rises above it, so a flight is unlikely to get past that km), headwind or crosswind (the slowest leg, at its strongest part, so it can exceed that leg\'s mean in legs; crosswind\'s wind_kmh is the whole wind there, not its cross part), unstable, advisory, partial (the flight stops at an unknown or past_run stop; speaks for the read part to covered_to_km), weak, unchecked (a check could not be made, a forcing-model reading is missing, or three_hourly frames), ceiling (no listed issue on the checked stretches; the lowest top of lift), no_forecast. weak: true on partial or unchecked: the read part was weak. covered_km: km read before the stop; unforecast_km: km before the stop with no reading.',
  route_stop: 'The first place the flight ends: wind_blocks, night (the sun is down at arrival, before sunrise or after sunset; at km 0, start later), past_run, the start of the first joined no-lift or unknown stretch of 2 km or more (no_lift, unknown), or the no-lift gap where shorter ones add up to 2 km or 10 % of the line; a lone shorter gap is crossed on glide, not assessed. A stop for no_lift, night or wind_blocks means the flight lands short there whatever the verdict; a no_lift verdict names that stop, and stretches give the part flown, then the stretch it stops on; arrivals after a stop are null, and a next day\'s call starts there. After an unknown or past_run stop, hazards read further on are still named, beyond_stop. three_hourly: times on those frames are coarse. The app view, which judges 3-hourly and dusk hours less strictly, can show a better verdict.',
  route_flags: 'On a route answer and each alternative. checks_incomplete: a weather check could not be made on the part flown; parent_unread: the forcing model\'s check is missing for a daylight arrival; either leaves at best unchecked. ground_average_unlikely: with speed_basis ground_average no wind is applied, and the wind from that km equals or beats the speed given, so the times will not hold: call again with still_air. basis.model_fallback: the finer model Auto left because the line needs more reads than one call may make. start_local.in_past: the start has passed. Legs and a verdict\'s leg count turnpoints from 1; a negative tailwind_kmh is a headwind, and a leg\'s is its mean.',
  route_stretches: 'Stretches give lift: each one\'s lowest lift_top_msl_m and middle climb_mps, and the factor of a hazard, advisory, unstable or overdeveloped one (weak: cumulus spreads out and shades the ground; its climb_mps is before shading). hazards_on_arrival can fall inside any of them, and lists storm-risk too (advisory: true), whatever the verdict. In stretches, unchecked is read but held by the rules behind the unchecked verdict, and unknown has no reading. Lists past 12 items end with a more_ count. alternatives re-fly the line 60 min earlier, 30 and 60 min later and 5 km/h slower (same_hours_read: they read no forecast hour the base did not, though each place is met at another time; not_available: more forecast than one call may read or its 20 s ran out, so call route at that start or speed; or a start already past or before the run, or a speed under 10 km/h).'
};

/** Single words the answers use as verdicts or values, and the entry that explains them. */
const VERDICTS: Record<string, keyof typeof GLOSSARY> = {
  on: 'launch_fit', cross: 'launch_fit', gusty: 'launch_fit', estimated: 'launch_fit', calm: 'launch_fit', any_direction: 'launch_fit',
  clear: 'checked', warning: 'checked', unknown: 'checked', hazard: 'hazards', storm: 'hazards', showers: 'hazards', rain: 'hazards', gusts: 'hazards',
  unstable: 'advisories', wet: 'advisories', tailwind: 'kept_out', cu: 'cloud_regime', od: 'cloud_regime', cloudbase: 'lift_top_msl_m', ceiling: 'lift_top_msl_m',
  window: 'windows', outlook: 'kinds', map: 'kinds', dropped: 'kinds', night: 'limit', climb: 'climb_mps', height: 'limit'
};
/** Each glossary entry by the names its text gives (snake_case or hyphenated), so `words` finds an inner name such as cross_hours or storm-risk. */
const GLOSSARY_BY_NAME = (() => {
  const byName = new Map<string, (keyof typeof GLOSSARY)[]>();
  for (const [key, text] of Object.entries(GLOSSARY) as [keyof typeof GLOSSARY, string][]) {
    for (const name of new Set((text.match(/\b[a-z][a-z0-9]*(?:[_-][a-z0-9]+)+\b/g) ?? []).map(word => word.replaceAll('-', '_')))) byName.set(name, [...byName.get(name) ?? [], key]);
  }
  return byName;
})();
/** Entries a name not a key may pull in, and the answer's size: past it, words are named in ask_again but not explained. */
const ENTRIES_PER_NAME = 2, WORDS_BYTES = 3300;
/** Entries whose text has `name` as a whole word (a value such as lee or unchecked), for names of 3 letters or more; not_assessed first, as what no check covers. */
const mentions = (name: string) => name.length < 3 || !/^[a-z0-9_]+$/.test(name) ? []
  : (Object.keys(GLOSSARY) as (keyof typeof GLOSSARY)[]).filter(key => new RegExp(`(?<![\\w-])${name.replaceAll('_', '[_ -]')}(?![\\w-])`, 'i').test(GLOSSARY[key])).sort((a, b) => Number(b === 'not_assessed') - Number(a === 'not_assessed'));
/** The glossary entries `words` name: a key's own entry, a verdict's, else the first entries that name it. */
function explain(words: readonly string[]) {
  const glossary: Partial<Record<keyof typeof GLOSSARY, string>> = {}, unknown: string[] = [], later: string[] = [];
  let bytes = 0;
  for (const word of words) {
    const name = word.trim().toLowerCase().replace(/[\s-]+/g, '_');
    const keys = Object.hasOwn(GLOSSARY, name) ? [name as keyof typeof GLOSSARY] : Object.hasOwn(VERDICTS, name) ? [VERDICTS[name]!] : (GLOSSARY_BY_NAME.get(name) ?? mentions(name)).slice(0, ENTRIES_PER_NAME);
    if (!keys.length) { unknown.push(word); continue; }
    const added = keys.filter(key => !(key in glossary));
    if (!added.length) continue;
    const size = added.reduce((sum, key) => sum + JSON.stringify(GLOSSARY[key]).length + key.length + 4, 0);
    if (bytes && bytes + size > WORDS_BYTES) { later.push(word); continue; }
    bytes += size;
    for (const key of added) glossary[key] = GLOSSARY[key];
  }
  return { glossary, ...(unknown.length ? { unknown_words: unknown } : {}), ...(later.length ? { ask_again: later } : {}) };
}

const MAX_RUNS = 12, RUN_EXPIRY_MARGIN_MS = 600_000;
/** The runs of `model` still readable for 10 more minutes, newest first (a cycle built twice: the later expiry, then the later id, as previousRun), without rolled-back ones: what point's and column's `run` take. */
async function keptRuns(api: Api, model: string, now: number, signal: AbortSignal | undefined) {
  const latest = await api.latest(model, { signal }), rolledBack = new Set(latest.rolledBackFrom ?? []);
  const kept = (latest.retained ?? []).filter(row => !rolledBack.has(row.buildId) && Date.parse(row.expiresAt) - RUN_EXPIRY_MARGIN_MS > now)
    .sort((a, b) => Date.parse(b.cycle) - Date.parse(a.cycle) || Date.parse(b.expiresAt) - Date.parse(a.expiresAt) || b.buildId.localeCompare(a.buildId));
  return {
    runs: kept.slice(0, MAX_RUNS).map(row => ({ run: row.buildId, cycle_utc: row.cycle, expires_utc: row.expiresAt, ...(row.buildId === latest.manifest.buildId ? { latest: true } : {}) })),
    truncated: kept.length > MAX_RUNS
  };
}

/**
 * The `catalog` tool. By default the models, which cover a place and which Auto picks there now, and the glossary's
 * keys; `words` answers only their glossary entries, `model` only that model's row and kept runs.
 */
export async function catalogAnswer(api: Api, request: { place: Place | null; words?: readonly string[] | undefined; model?: string | undefined }, options: Pick<Options, 'now' | 'signal'>) {
  const now = options.now(), { place, words, model } = request, asked = !!words?.length || model !== undefined;
  const rows = !asked || model !== undefined ? await api.catalog({ signal: options.signal }) : [];
  const auto = place && !asked ? await resolveAutoBuild(api, { ...place, validTimeMs: now, now: options.now, layers: LIFT_LAYERS, signal: options.signal }) : null;
  const models = (asked && model === undefined ? [] : PRODUCTS).filter(product => model === undefined || product.modelId === model).map(product => {
    const row = rows.find(entry => entry.model === product.modelId), frameHours = product.frameHours;
    return {
      model: product.modelId, label: product.label, attribution: product.attribution, forced_by: product.forcingModel ?? null,
      grid_km: Math.round(product.nominalDxMeters / 100) / 10, cycles_utc: product.forecast.cycleHoursUtc,
      hourly_map_hours: product.mapEndHour ?? frameHours.at(-1) ?? null, horizon_hours: frameHours.at(-1) ?? null,
      covers_place: place ? withinGeographicBounds(place.lat, place.lon, product.bounds) : null,
      available: row?.available ?? false, latest_cycle_utc: row?.cycle ?? null
    };
  });
  return {
    now_utc: new Date(now).toISOString(),
    ...(!asked || model !== undefined ? { models } : {}),
    ...(asked ? {} : { auto_pick_now: auto ? auto.build.manifest.model : null, glossary_keys: Object.keys(GLOSSARY) }),
    ...(model === undefined ? {} : models[0]?.available ? await keptRuns(api, model, now, options.signal) : { runs: [], truncated: false }),
    ...(words?.length ? explain(words) : {})
  };
}
