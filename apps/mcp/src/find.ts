import { expectedDaylight, isGoneRun, launchTileHours, localMs, nextDay, siteDay, timeZoneOffsetMinutesAt, type PinnedBuild } from '@av/client';
import { ALL_GOOD } from '@av/client/launch-fit';
import { SITE_TILES } from '@av/client/site-version';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { launchTileAt, type LaunchTile } from '@av/contracts/launch-file';
import { DEFAULT_MODEL } from '@av/contracts/model-options';
import { PRODUCTS } from '@av/contracts/models';
import { appLink, autoPicker, basis, covers, dayFrames, NOT_ASSESSED, today, weekday, type Api, type Options, type Place } from './forecast.ts';
import { applied, cause, daysRanked, dayWindows, GROUND_GAP_M, judgeHour, localTime, lowVisibility, nearness, round, rulesOf, union, WINDOWS, withReason, type Goal, type JudgedHour, type Rules } from './hours.ts';
import { back, daysWithRuns, keptList, pastDays } from './history.ts';
import { directions, distanceKm, nearbyLaunches, spot, spotOf, type NearLaunch } from './launches.ts';
import { ATTRIBUTION } from './resolve.ts';
import { UpstreamLimitError, type LaunchClient } from './upstream.ts';

type FindApi = Api & Pick<LaunchClient, 'launchTile' | 'keptRuns' | 'keptRun'>;
interface FindRequest extends Place {
  readonly radius_km?: number;
  readonly date?: string;
  readonly days?: number;
  readonly goal?: Goal;
  readonly limits?: Rules['limits'];
  readonly between?: Rules['between'];
  readonly country?: string;
  readonly issued_days_before?: number;
}

/** A request the tool cannot answer as asked; its message says how to ask. */
export class AskError extends Error {}

/** Past days a call may reach back, and read at once. */
export const PAST_DAYS = 14;
const PAST_REACH_DAYS = 21;
/** Radii a past call without one tries, largest first, until its tiles fit `TILE_BUDGET`. */
const PAST_RADII = [200, 100, 50];
/** A day row lists this many launches when the call asks for more days than this; `top_launches` then ranks them across days. */
const FULL_DAYS = 3, TOP = 10;
/** Launches listed a day; tiles one call may read, nearest first, which leaves the rest of its requests for runs and retries; and how many it unpacks at once. */
const LISTED = 5, TILE_BUDGET = 130, TILE_READS = 4;
/** Launches this close share their weather: the best one is listed. */
const SAME_PLACE_KM = 3;
/** Runs tried for a launch file, newest first. */
const RUNS_TRIED = 3;
/** No further tile is asked for after this long: a chat client gives up on a slow answer. */
const READ_MS = 25_000;
const FIND_NOT_ASSESSED = [...NOT_ASSESSED.filter(item => item !== 'launch-fit'), 'sheared-climb', 'ridge-lift'];

/** Runs `work` over `items`, `TILE_READS` at a time: a full tile takes megabytes to unpack. */
async function eachOf<T>(items: readonly T[], work: (item: T) => Promise<void>, at = TILE_READS): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: at }, async () => { for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item); }));
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) { const id = key(item), group = groups.get(id); if (group) group.push(item); else groups.set(id, [item]); }
  return groups;
}

type Tile = readonly [x: number, y: number];
const tileOf = ({ lat, lon }: Place) => { const { x, y } = launchTileAt(lat, lon); return `${x}/${y}`; };
/** The z8 tiles that hold `launches`, nearest launch first. */
const tilesOf = (launches: readonly NearLaunch[]): Tile[] =>
  [...new Map(launches.map(launch => { const { x, y } = launchTileAt(launch.lat, launch.lon); return [tileOf(launch), [x, y] as const]; })).values()];

/** The newest run of `latest`'s model that has its launch file and still reaches the day, or null. `tried` keeps each run it opened, null for one without a file, no longer kept, or (told to `lost`) unreadable. `stop` says that time is up. */
async function runWithLaunches(api: FindApi, latest: PinnedBuild, tile: Tile, reaches: (build: PinnedBuild) => boolean, tried: Map<string, PinnedBuild | null>, lost: (error: unknown) => void, stop: () => boolean, signal: AbortSignal): Promise<PinnedBuild | null> {
  const { model, buildId } = latest.manifest;
  const older = (latest.retained ?? []).map(row => row.buildId).filter(id => id < buildId).sort().reverse().slice(0, RUNS_TRIED - 1);
  for (const id of [buildId, ...older]) {
    let build = tried.get(id);
    if (build === undefined) {
      if (stop()) return null;
      let opened: PinnedBuild | null = null;
      try {
        opened = id === buildId ? latest : await api.run(model, id, { signal });
        build = await api.launchTile(opened, ...tile, signal) === 'not-ready' ? null : opened;
      } catch (error) {
        if (signal.aborted) throw error;
        // The run's other tiles may still read: `readRun` counts what does not.
        build = isGoneRun(error) ? null : opened;
        if (!build && !isGoneRun(error)) lost(error);
      }
      tried.set(id, build);
    }
    if (build && reaches(build)) return build;
  }
  return null;
}

type DayFrames = NonNullable<ReturnType<typeof dayFrames>>;
const lastFrame = (day: DayFrames) => Math.max(...day.frames.values());

/** One launch on one day, cut down to what an answer may show: a large radius judges thousands. */
function judge(launch: NearLaunch, tile: LaunchTile, index: number, build: PinnedBuild, day: DayFrames, timeZone: string, light: ReturnType<typeof siteDay>, rules: Rules, now: number) {
  const mapped = day.kind === 'map', lastMapped = lastFrame(day), dark = light.sun !== null && light.sun.sunset <= now;
  const groundM = Number.isNaN(tile.groundM[index]!) ? null : tile.groundM[index]!;
  const uncertain = groundM === null || launch.altitude === undefined || Math.abs(groundM - launch.altitude) > GROUND_GAP_M;
  const hours = launchTileHours(tile, index, build, at => { const ms = day.frames.get(at) ?? day.tail.get(at); return ms !== undefined && !dark && light.daylight(ms) && ms + 3_600_000 > now; })
    .map(hour => {
      const tail = day.tail.size > 0 && Date.parse(hour.frame.validTime) > lastMapped, judged = judgeHour(hour, build, { timeZone, now, mapped: mapped && !tail, rules, launch, uncertain });
      // A point past the hourly map opens no window, yet its storm is the pilot's to know.
      return tail ? withReason(judged, { id: 'unchecked', kind: 'unchecked' }) : judged;
    });
  const windows = dayWindows(hours, { rules, uncertain, mapped, cutMs: light.daylight(lastMapped + 3_600_000) ? lastMapped : null });
  const times = (keep: (hour: JudgedHour) => boolean) => hours.filter(keep).flatMap(({ hour }) => hour.local_time ?? []);
  // The whole day's, in a window or not: what stands an hour past the window is still the pilot's to know.
  const byId = (pick: (hour: JudgedHour['hour']) => readonly string[] | undefined) => Object.fromEntries(union(hours, pick).map(id => [id, times(({ hour }) => !!pick(hour)?.includes(id))]));
  return {
    launch, groundM: round(groundM), uncertain, sunset: light.sun && localTime(light.sun.sunset, timeZone),
    /** Nothing of the day could be checked, as past the edge of a regional model's stars: the global model may. */
    unread: hours.some(hour => hour.inHours) && hours.every(({ out, inHours }) => !inHours || out === 'unchecked'), windows: windows.slice(0, WINDOWS), more: Math.max(0, windows.length - WINDOWS), keptOut: windows.length ? null : cause(hours, dark || !light.sun),
    hazardHours: byId(hour => hour.hazards), cautionHours: byId(hour => hour.cautions), advisoryHours: byId(hour => hour.advisories), lowCloudHours: times(({ hour }) => !!hour.low_cloud),
    lowVisibilityHours: times(lowVisibility), visibilityRead: hours.length ? hours.some(({ visibilityM }) => visibilityM !== null) : null,
    uncheckedHours: times(({ hour, out }) => hour.checked === 'unknown' || out === 'unchecked'),
    nearest: windows.length ? undefined : hours.filter(hour => hour.inHours).sort((a, b) => nearness(a, b, rules))[0]
  };
}
type Judged = ReturnType<typeof judge>;

const launchFacts = ({ launch, groundM, uncertain, sunset }: Judged, timeZone: string, ms: number) => {
  const own = resolveSiteTimeZone(launch.lat, launch.lon).timeZone;
  return {
    name: launch.name, region: launch.region, country: launch.country, lat: launch.lat, lon: launch.lon, distance_km: Math.round(launch.distanceKm),
    altitude_msl_m: launch.altitude ?? null, model_ground_m: groundM, ...(uncertain ? { launch_wind_uncertain: true } : {}),
    sunset, ...(timeZoneOffsetMinutesAt(ms, own) === timeZoneOffsetMinutesAt(ms, timeZone) ? {} : { own_time_zone: own })
  };
};

function tally(ids: readonly string[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]));
}

/** The launches with a window, best first, and of equal ones the nearest. */
const byWindow = (judged: readonly Judged[]) => judged.filter(item => item.windows.length).sort((a, b) => b.windows[0]!.score - a.windows[0]!.score || b.windows[0]!.hours - a.windows[0]!.hours || a.launch.distanceKm - b.launch.distanceKm);

/** One run's launches on one day, best first. */
function group(build: PinnedBuild, date: string, day: DayFrames, judged: readonly Judged[], place: Place, timeZone: string, rules: Rules, appOrigin: string, most = LISTED) {
  const usable = byWindow(judged);
  const listed: { item: Judged; also: NearLaunch[] }[] = [];
  for (const item of usable) {
    const near = listed.find(other => distanceKm(other.item.launch, item.launch) <= SAME_PLACE_KM);
    if (near) near.also.push(item.launch); else if (listed.length < most) listed.push({ item, also: [] });
  }
  const outlook = day.kind === 'outlook', light = siteDay(date, timeZone, place), last = lastFrame(day), short = !outlook && light.daylight(last + 3_600_000), lit = [...day.frames.values()].filter(light.daylight).length;
  // Nothing usable anywhere: the hour nearest to it says how bad the day is.
  const closest = usable.length ? undefined : judged.reduce<Judged | undefined>((best, item) => item.nearest && (!best || nearness(item.nearest, best.nearest!, rules) < 0) ? item : best, undefined), hour = closest?.nearest?.hour;
  return {
    run: build.manifest.buildId, model: build.manifest.model, kind: outlook ? 'early_look' : 'map', ...(short || lit < expectedDaylight(light, build) ? { partial_day: true } : {}), ...(short ? { hourly_until: localTime(last, timeZone) } : {}), ...(judged.some(item => item.visibilityRead === false) && !judged.some(item => item.visibilityRead) ? { visibility_unread: true } : {}),
    launches_read: judged.length, launches_with_window: usable.length,
    kept_out: tally(judged.flatMap(({ keptOut }) => keptOut ?? [])), launches_with_hazard_hours: tally(judged.flatMap(({ hazardHours, advisoryHours }) => [...Object.keys(hazardHours), ...'storm-risk' in advisoryHours ? ['storm-risk'] : []])),
    launches: listed.map(({ item, also }) => ({
      ...launchFacts(item, timeZone, light.start), wind_directions: directions(item.launch), also_within_3_km: also.slice(0, 5).map(launch => ({ name: launch.name, good: directions(launch).good, ...(launch.windEstimated ? { estimated_from_terrain: true } : {}) })),
      ...(outlook ? { early_look: item.windows[0]!.shown } : { windows: [...item.windows].sort((a, b) => a.ms - b.ms).map(window => window.shown), ...(item.more ? { more_windows: item.more } : {}), ...(item.windows[0]!.xc ? { xc: item.windows[0]!.xc } : {}) }),
      hazard_hours: item.hazardHours, caution_hours: item.cautionHours, advisory_hours: item.advisoryHours, low_cloud_hours: item.lowCloudHours, low_visibility_hours: item.lowVisibilityHours, unchecked_hours: item.uncheckedHours,
      ...'kept' in build ? {} : appLink(appOrigin, build, item.launch, item.windows[0]!.validTime)
    })),
    ...(closest && hour ? { closest_hour: { ...launchFacts(closest, timeZone, light.start), local_time: hour.local_time, kept_out: closest.nearest!.out, stars: hour.stars, climb_mps: hour.climb_mps, wind_10m: hour.wind_10m, wind_750m_above_model_ground: hour.wind_750m_above_model_ground,
      hazards: hour.hazards, cautions: hour.cautions ?? [], advisories: hour.advisories, ...(hour.low_cloud ? { low_cloud: true } : {}), missing_checks: hour.missing_checks } } : {})
  };
}

/** Drops what is empty: an answer of many days says only what each holds. */
const prune = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined && !(Array.isArray(value) ? !value.length : value !== null && typeof value === 'object' && !Object.keys(value).length)));

/** A day of a long past range: its flags and counts, and its best launch's first window with every hazard, caution, advisory and unchecked hour. */
function compact({ run: _run, model: _model, kind: _kind, kept_out: _out, launches, closest_hour: closest, ...day }: ReturnType<typeof group>) {
  const best = launches[0] as (typeof launches)[number] & { windows?: Record<string, unknown>[]; early_look?: unknown; more_windows?: number };
  const window = best?.windows?.[0];
  return prune({ ...day,
    best_launch: best && prune({ name: best.name, distance_km: best.distance_km, ...best.launch_wind_uncertain ? { launch_wind_uncertain: true } : {},
      window: window && prune({ from: window.from, to: window.to, hours: window.hours, stars: window.stars, launch_fit: window.launch_fit, max_gust_mps: (window.wind_10m as { max_gust_mps?: number } | undefined)?.max_gust_mps,
        max_lift_above_launch_m: window.max_lift_above_launch_m, cautions: window.cautions, advisories: window.advisories, xc: window.xc }),
      early_look: best.early_look, other_windows: (best.windows?.length ?? 1) - 1 + (best.more_windows ?? 0) || undefined,
      hazard_hours: best.hazard_hours, caution_hours: best.caution_hours, advisory_hours: best.advisory_hours, low_cloud_hours: best.low_cloud_hours, low_visibility_hours: best.low_visibility_hours, unchecked_hours: best.unchecked_hours }),
    closest_hour: closest && prune({ name: closest.name, local_time: closest.local_time, kept_out: closest.kept_out, stars: closest.stars, hazards: closest.hazards, cautions: closest.cautions, advisories: closest.advisories,
      ...'low_cloud' in closest ? { low_cloud: true } : {}, missing_checks: closest.missing_checks }) });
}

/** Across days, the launches the forecast gave a window on most days, a 3 km cluster once: days with a window of days read, the median of each day's best stars, and the hours of window in all. */
function topLaunches(reads: readonly DayRead[]) {
  const byLaunch = new Map<NearLaunch, { item: Judged; days: number; partial: number; withWindow: number; stars: number[]; hours: number }>();
  for (const { judged, past } of reads) for (const item of judged) {
    let row = byLaunch.get(item.launch);
    if (!row) byLaunch.set(item.launch, row = { item, days: 0, partial: 0, withWindow: 0, stars: [], hours: 0 });
    row.days++;
    if (past?.hourlyFrom !== undefined) row.partial++;
    if (!item.windows.length) continue;
    row.withWindow++; row.hours += item.windows.reduce((sum, window) => sum + window.hours, 0);
    const stars = (item.windows[0]!.shown as { stars?: number | null }).stars;
    if (stars !== null && stars !== undefined) row.stars.push(stars);
  }
  const median = (list: readonly number[]) => { const sorted = [...list].sort((a, b) => a - b), mid = sorted.length >> 1; return sorted.length ? sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2 : null; };
  const ranked = [...byLaunch.values()].filter(row => row.withWindow).sort((a, b) => b.withWindow - a.withWindow || (median(b.stars) ?? 0) - (median(a.stars) ?? 0) || b.hours - a.hours || a.item.launch.distanceKm - b.item.launch.distanceKm);
  const listed: typeof ranked = [];
  for (const row of ranked) if (listed.length < TOP && !listed.some(other => distanceKm(other.item.launch, row.item.launch) <= SAME_PLACE_KM)) listed.push(row);
  return listed.map(({ item: { launch }, days, partial, withWindow, stars, hours }) => ({
    name: launch.name, lat: launch.lat, lon: launch.lon, distance_km: Math.round(launch.distanceKm), altitude_msl_m: launch.altitude ?? null,
    days_with_window: withWindow, days_read: days, ...partial ? { days_partial: partial } : {}, median_best_stars: median(stars), window_hours: hours
  }));
}

/** One day to read from a run: all launches asked for, or `only` those another model has no forecast for. */
interface DayRead { readonly build: PinnedBuild; readonly date: string; readonly day: DayFrames; readonly only?: ReadonlySet<NearLaunch>; readonly judged: Judged[]; readonly missing: Set<NearLaunch>; readonly past?: PastRead }
/** A past day's read: its clock is local midnight, so every hour of it is judged; launches outside the model or absent from an older catalogue's file are counted apart. */
interface PastRead { readonly now: number; readonly hourlyFrom?: number; readonly notCovered: Set<NearLaunch>; readonly notKept: Set<NearLaunch> }

/** The `find` tool: the named launches around a place, ranked for each asked day by the window the forecast gives them. */
export async function findLaunches(api: FindApi, request: FindRequest, { appOrigin, now: clock, signal }: Options) {
  const place = { lat: request.lat, lon: request.lon }, now = clock(), zone = resolveSiteTimeZone(place.lat, place.lon), timeZone = zone.timeZone, localToday = today(now, timeZone);
  const radius = request.radius_km ?? 200, rules = rulesOf(request), dates = [request.date ?? localToday];
  // Without days, a past date stops at yesterday, and one asked as issued N days before at the last day that run can be made for.
  const issuedBy = request.issued_days_before, endBefore = issuedBy === undefined ? localToday : back(localToday, -issuedBy);
  const wanted = request.days ?? (dates[0]! < endBefore ? Math.min(3, Math.round((Date.parse(endBefore) - Date.parse(dates[0]!)) / 86_400_000)) : 3);
  while (dates.length < wanted) dates.push(nextDay(dates.at(-1)!));
  // As issued days before, a coming day too reads the kept run that gave it, once that run was made.
  const past = issuedBy !== undefined || dates[0]! < localToday;
  if (issuedBy !== undefined && back(dates.at(-1)!, issuedBy) >= localToday) {
    throw new AskError(`The run issued ${issuedBy} days before ${dates.at(-1)} is not kept yet: ask dates up to ${back(localToday, 1 - issuedBy)}, or without issued_days_before for the latest forecast`);
  }
  if (issuedBy === undefined && past && dates.at(-1)! >= localToday) {
    const before = dates.filter(date => date < localToday).length;
    throw new AskError(`Past and coming days take two calls: date ${dates[0]}, days ${before}, then date ${localToday}, days ${Math.min(dates.length - before, 7)}`);
  }
  if (!past && (request.days ?? 0) > 7) throw new AskError('Up to 7 coming days: days over 7 reach only past days');
  if (past && dates[0]! < back(localToday, PAST_REACH_DAYS)) throw new AskError(`Past days reach back ${PAST_REACH_DAYS} days there, to ${back(localToday, PAST_REACH_DAYS)}`);
  const { launches: near, nearest } = await nearbyLaunches(appOrigin, place, radius, request.country?.toUpperCase(), signal);
  // A closed launch has no direction either, so one without is counted and never suggested. One that takes any wind is no slope.
  let known = near.filter(launch => launch.wind && !(rules.goal === 'wind' && launch.wind === ALL_GOOD));
  const first = tilesOf(known)[0];
  const head = {
    now_utc: new Date(now).toISOString(),
    place: { ...place, time_zone: timeZone, time_zone_is_utc_fallback: zone.isUtcFallback, today: localToday },
    goal: request.goal ?? 'soaring', ...applied(rules), radius_km: radius, country: request.country?.toUpperCase() ?? null, launches_in_radius: near.length, launches_without_direction: near.length - known.length, attribution: ATTRIBUTION
  };
  if (!first) {
    return { ...head, days: [], runs: {} as Record<string, never>, not_assessed: [], reason: near.length ? 'no_launch_with_known_direction' : 'no_launches_in_radius',
      ...(nearest ? { nearest_launch: { name: nearest.name, region: nearest.region, country: nearest.country, lat: nearest.lat, lon: nearest.lon, distance_km: Math.round(nearest.distanceKm) } } : {}) };
  }

  let budget = TILE_BUDGET, failed: unknown, read = 0, lostRun = false, lostGlobal = false;
  const late = () => clock() - now > READ_MS;
  const lights = new Map<string, ReturnType<typeof siteDay>>();
  /** Daylight at `launch`, shared within 0.1°: sunset moves by about a minute at most, and working it out for each of thousands is most of the call's CPU. */
  const daylight = (date: string, launch: Place) => {
    const lat = Math.round(launch.lat * 10) / 10, lon = Math.round(launch.lon * 10) / 10, key = `${date}/${lat}/${lon}`;
    let light = lights.get(key);
    if (!light) lights.set(key, light = siteDay(date, timeZone, { lat, lon }));
    return light;
  };
  const pick = autoPicker(api, place, signal, clock, rules.xc ? dates : []), tried = new Map<string, PinnedBuild | null>(), runs = new Map<string, { build: PinnedBuild; superseded: boolean }>();
  /** `date` from `latest`, or from the newest run before it with a launch file; null when the run does not reach the day. */
  const plan = async (latest: PinnedBuild, date: string, only?: ReadonlySet<NearLaunch>): Promise<DayRead | 'not_ready' | null> => {
    const wanted = dayFrames(latest, date, timeZone);
    if (!wanted) return null;
    // An earlier run may stop short of the day's flying hours: one that has no afternoon, or is over by now, cannot stand for the latest.
    const until = Math.min(lastFrame(wanted), Math.max(localMs(date, 13 * 60, timeZone), date === localToday ? now : 0));
    const reaches = (candidate: PinnedBuild) => { const day = dayFrames(candidate, date, timeZone); return day !== null && (day.kind === 'outlook' ? wanted.kind === 'outlook' || latest.manifest.model === DEFAULT_MODEL : lastFrame(day) >= until); };
    const build = await runWithLaunches(api, latest, first, reaches, tried, error => { failed = error; lostRun = true; }, () => late() && (lostRun = true), signal);
    if (!build) return 'not_ready';
    runs.set(build.manifest.buildId, { build, superseded: build.manifest.buildId !== latest.manifest.buildId });
    return { build, date, day: dayFrames(build, date, timeZone)!, ...(only ? { only } : {}), judged: [], missing: new Set() };
  };
  /** `date` from the global model, null where it has none to give, `unread` where that is not known: another model's answer in hand outlives a failure here. */
  let global: PinnedBuild | null = null;
  const planGlobal = async (date: string, only?: ReadonlySet<NearLaunch>) => {
    if (lostGlobal || late()) return 'unread';
    try {
      global ??= await api.latest(DEFAULT_MODEL, { signal });
      const row = await plan(global, date, only);
      return row === 'not_ready' ? null : row;
    } catch (error) {
      if (signal.aborted) throw error;
      failed = error; lostGlobal = true;
      return 'unread';
    }
  };
  /** Judges every day of one run, reading each tile once. A launch without a forecast, or whose tile failed, is `missing`. */
  const readRun = async (days: readonly DayRead[], reads = TILE_READS) => {
    const { build } = days[0]!, wanted = known.filter(launch => days.some(({ only }) => !only || only.has(launch)));
    const miss = (launches: readonly NearLaunch[], kind: 'missing' | 'notCovered' | 'notKept' = 'missing') => {
      for (const row of days) for (const launch of launches) if (!row.only || row.only.has(launch)) (kind !== 'missing' && row.past ? row.past[kind] : row.missing).add(launch);
    };
    const inside = wanted.filter(launch => covers(build.manifest.model, launch)), members = groupBy(inside, tileOf), tiles = tilesOf(inside);
    miss(wanted.filter(launch => !covers(build.manifest.model, launch)), 'notCovered');
    for (const [x, y] of tiles.splice(budget)) miss(members.get(`${x}/${y}`)!);
    budget -= tiles.length;
    await eachOf(tiles, async ([x, y]) => {
      const here = members.get(`${x}/${y}`)!;
      if (late()) { miss(here); return; }
      let tile: Awaited<ReturnType<FindApi['launchTile']>>;
      try { tile = await api.launchTile(build, x, y, signal); }
      catch (error) {
        if (signal.aborted) throw error;
        // One lost tile, or a spent request limit, leaves its launches unread, not the pilot without an answer.
        failed = error; miss(here);
        return;
      }
      read++;
      // A kept run's file without the tile holds none of these launches: from an older catalogue, or a run kept before them.
      if (typeof tile === 'string') { miss(here, 'kept' in build ? 'notKept' : 'missing'); return; }
      const rows = new Map(Array.from({ length: tile.latE5.length }, (_, i) => [spot(tile.latE5[i]!, tile.lonE5[i]!), i]));
      for (const launch of here) {
        const row = rows.get(spotOf(launch));
        // A past run's file from an older catalogue lacks the launches added since: not kept, not outside the model.
        if (row === undefined) { miss([launch], tile.sites === SITE_TILES.version ? 'missing' : 'notKept'); continue; }
        for (const { date, day, only, judged, missing, past: kept } of days) {
          if (only && !only.has(launch)) continue;
          const item = judge(launch, tile, row, build, day, timeZone, daylight(date, launch), rules, kept?.now ?? now);
          // Another model knows no more about a launch whose height is not known.
          if (item.unread && build.manifest.model !== DEFAULT_MODEL && !(launch.altitude === undefined && rules.limits?.min_lift_above_launch_m !== undefined)) missing.add(launch); else judged.push(item);
        }
      }
    }, reads);
  };

  if (past) {
    // One model for every day: the finest covering the place that has a run each day asked, else the one with the most days.
    const models = PRODUCTS.filter(product => covers(product.modelId, place)).sort((a, b) => a.nominalDxMeters - b.nominalDxMeters);
    const issued = request.issued_days_before ?? 0;
    const lists = await Promise.all(models.map(async product => {
      const list = await keptList(api, product.modelId, signal);
      return { model: product.modelId, list, days: daysWithRuns(list, dates, timeZone, Math.max(...product.frameHours), issued), covered: known.filter(launch => covers(product.modelId, launch)).length };
    }));
    // A model whose list could not be read is chosen only when none could: its days are then unread. A small domain that
    // leaves out a tenth of the launches a wider model has would answer "where" for part of the circle only.
    const listed = lists.filter(row => row.list), widest = Math.max(...lists.map(row => row.covered)), from = (listed.length ? listed : lists).filter(row => row.covered >= 0.9 * widest);
    const chosen = from.find(row => row.days === dates.length) ?? from.reduce<(typeof lists)[number] | undefined>((best, row) => !best || row.days > best.days ? row : best, undefined);
    if (!chosen) throw new AskError('No forecast model covers this place');
    const modelReason = !listed.length ? 'history_unread' : chosen.days === dates.length ? 'finest_with_every_day' : 'most_days';
    // Each past day has its own run, so a call reads its tiles once a day.
    const inModel = (radiusKm: number) => known.filter(launch => launch.distanceKm <= radiusKm && covers(chosen.model, launch));
    const tiles = (radiusKm: number) => tilesOf(inModel(radiusKm)).length, tried = request.radius_km !== undefined ? [radius] : PAST_RADII;
    // A radius with no launch in it is no answer: a wider one is refused with how many days fit there instead.
    const radiusKm = tried.find(km => tiles(km) > 0 && tiles(km) * Math.max(chosen.days, 1) <= TILE_BUDGET);
    if (radiusKm === undefined && !tiles(tried[0]!)) throw new AskError(`The kept forecast model here (${chosen.model}) covers none of the launches within ${tried[0]} km`);
    if (radiusKm === undefined) {
      const at = tried.filter(km => tiles(km) > 0).at(-1) ?? tried[0]!, fit = Math.floor(TILE_BUDGET / Math.max(tiles(at), 1));
      throw new AskError(fit ? `Too many launches over ${dates.length} past days: ask fewer days or a smaller radius_km (${fit} days fit at ${at} km)` : `Too many launches at ${at} km: ask a smaller radius_km`);
    }
    const within = near.filter(launch => launch.distanceKm <= radiusKm);
    known = known.filter(launch => launch.distanceKm <= radiusKm);
    const { keptSince, days: pastRows } = await pastDays(api, chosen.model, chosen.list, dates, timeZone, signal, issued);
    const rows = pastRows.map(row => row.kind !== 'kept' ? { row } : { row, read: {
      build: row.build, date: row.date, day: dayFrames(row.build, row.date, timeZone)!, judged: [], missing: new Set<NearLaunch>(),
      past: { now: row.hourlyFrom ?? localMs(row.date, 0, timeZone), ...row.hourlyFrom === undefined ? {} : { hourlyFrom: row.hourlyFrom }, notCovered: new Set<NearLaunch>(), notKept: new Set<NearLaunch>() }
    } satisfies DayRead });
    const reads = rows.flatMap(({ read }) => read && read.day ? [read] : []);
    // Two runs at a time, TILE_READS tiles at once in all; the tile budget is taken before any read.
    const queue = [...groupBy(reads, ({ build }) => build.manifest.buildId).values()];
    await Promise.all([0, 1].map(async () => { for (let next = queue.shift(); next; next = queue.shift()) await readRun(next, TILE_READS / 2); }));
    if (!read && failed) throw failed;
    const most = dates.length > FULL_DAYS ? 1 : LISTED;
    const days = rows.map(({ row, read: kept }) => {
      const base = { date: row.date, weekday: weekday(row.date) };
      if (!kept?.day) return { ...base, kind: kept ? 'no_run' : row.kind };
      const { build, judged, missing, past: facts } = kept, created = new Date(Date.parse(build.manifest.createdAt)).toISOString();
      const counts = { ...missing.size ? { launches_unread: missing.size } : {}, ...facts!.notKept.size ? { launches_not_kept: facts!.notKept.size } : {}, ...facts!.notCovered.size ? { launches_not_covered: facts!.notCovered.size } : {} };
      const runFacts = { basis: 'forecast_not_observed', run: build.manifest.buildId, ...dates.length > FULL_DAYS ? {} : { created }, lead_hours: Math.round((localMs(row.date, 13 * 60, timeZone) - Date.parse(build.manifest.cycle)) / 3_600_000),
        ...facts!.hourlyFrom === undefined ? {} : { partial_day: true, hourly_from: localTime(facts!.hourlyFrom, timeZone) } };
      // Nothing judged: unread when a read failed or ran out of time or budget, else the run's file kept none of them.
      if (!judged.length) return { ...base, kind: missing.size ? 'unread' : 'not_kept', ...missing.size ? { unread_reason: late() || failed === undefined || failed instanceof UpstreamLimitError ? 'budget' : 'read_failed' } : {}, ...runFacts, ...counts };
      const ranked = group(build, row.date, kept.day, judged, place, timeZone, rules, appOrigin, most);
      return { ...base, kind: kept.day.kind === 'map' ? 'map' : 'early_look', ...runFacts, ...counts, ...dates.length > FULL_DAYS ? compact(ranked) : { groups: [ranked] } };
    });
    const runIds = new Map(reads.map(({ build }) => [build.manifest.buildId, build]));
    return {
      ...head, radius_km: radiusKm, launches_in_radius: within.length, launches_without_direction: within.length - known.length,
      ...request.radius_km === undefined && radiusKm !== radius ? { radius_reason: `${radius} km would read ${tiles(radius) * chosen.days} tiles over ${chosen.days} days` } : {},
      ...issued ? { issued_days_before: issued } : {},
      basis: 'forecast_not_observed', model: chosen.model, model_reason: modelReason,
      kept_since: keptSince,
      runs: Object.fromEntries([...runIds].map(([id, build]) => [id, { cycle: build.manifest.cycle, created: build.manifest.createdAt }])),
      not_assessed: FIND_NOT_ASSESSED,
      days,
      ...rules.xc ? daysRanked(reads.flatMap(({ date, build, judged, day }) => judged.length && day.kind === 'map' ? [{ date, model: build.manifest.model, xc: byWindow(judged)[0]?.windows[0]!.xc }] : [])) : {},
      ...dates.length > FULL_DAYS ? { top_launches: topLaunches(reads) } : {}
    };
  }

  // Asked for together, since each day waits on the same few reads; a failure is that day's to report.
  const picks = new Map((late() ? [] : dates).map(date => [date, pick(date, timeZone)] as const));
  for (const pending of picks.values()) pending.catch(() => {});
  const plans: { date: string; state: 'out_of_horizon' | 'not_ready' | 'unread' | 'read'; own?: DayRead; rest?: DayRead }[] = [];
  for (const date of dates) {
    let latest: PinnedBuild | null = null;
    try {
      if (late()) { plans.push({ date, state: 'unread' }); continue; }
      latest = await picks.get(date) ?? null;
    } catch (error) {
      if (signal.aborted) throw error;
      // The global model failing on a later day must not take the days in hand with it.
      failed = error;
      plans.push({ date, state: 'unread' });
      continue;
    }
    if (latest?.manifest.model === DEFAULT_MODEL) global = latest;
    let own: DayRead | 'not_ready' | 'unread' | null = latest && await plan(latest, date);
    // A regional model without a launch file must not leave its whole domain without an answer.
    if (own === 'not_ready' && latest!.manifest.model !== DEFAULT_MODEL) own = await planGlobal(date) ?? own;
    plans.push(own && typeof own !== 'string' ? { date, state: 'read', own } : { date, state: own === 'not_ready' && lostRun ? 'unread' : own ?? 'out_of_horizon' });
  }
  const isGlobal = ({ build }: DayRead) => build.manifest.model === DEFAULT_MODEL, own = plans.flatMap(row => row.own ?? []);
  for (const days of groupBy(own.filter(row => !isGlobal(row)), ({ build }) => build.manifest.buildId).values()) await readRun(days);
  // What the regional run has no forecast for, or could not give, the global model reads, as its own group: the two are never ranked together.
  for (const row of plans) {
    if (!row.own || isGlobal(row.own) || !row.own.missing.size) continue;
    const rest = await planGlobal(row.date, row.own.missing);
    if (rest && rest !== 'unread') row.rest = rest;
  }
  for (const days of groupBy([...own.filter(isGlobal), ...plans.flatMap(row => row.rest ?? [])], ({ build }) => build.manifest.buildId).values()) await readRun(days);
  if (!read && failed) throw failed;

  const days = plans.map(({ date, state, own, rest }) => {
    const base = { date, weekday: weekday(date) };
    if (!own) return { ...base, kind: state };
    const groups = [own, ...rest ? [rest] : []].filter(({ judged }) => judged.length), unread = (rest ?? own).missing.size;
    if (!groups.length) return { ...base, kind: 'unread', launches_unread: unread };
    return { ...base, kind: groups[0]!.day.kind === 'map' ? 'map' : 'early_look', ...(unread ? { launches_unread: unread } : {}),
      groups: groups.map(({ build, day, judged }) => group(build, date, day, judged, place, timeZone, rules, appOrigin)) };
  });
  return {
    ...head,
    runs: Object.fromEntries([...runs].map(([id, { build, superseded }]) => [id, { ...basis(build, now), ...(superseded ? { newer_run_available: true } : {}) }])),
    not_assessed: FIND_NOT_ASSESSED,
    ...(rules.xc ? daysRanked(plans.flatMap(({ date, own }) => own?.judged.length && own.day.kind === 'map' ? [{ date, model: own.build.manifest.model, xc: byWindow(own.judged)[0]?.windows[0]!.xc }] : [])) : {}),
    days
  };
}
