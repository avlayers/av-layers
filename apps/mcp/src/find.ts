import { classifyForecastDays, expectedDaylight, isGoneRun, launchTileHours, localMs, nextDay, pointCardValues, siteDay, timeZoneOffsetMinutesAt, wholeStars, type PinnedBuild } from '@av/client';
import { assessLaunchFit, FIT_CROSS, FIT_OFF, FIT_ON, GUST_CROSS_KMH, sectorLevel } from '@av/client/launch-fit';
import { paraglidingExcludedName } from '@av/client/sites';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { CLOUD_SUPPORT_MASK } from '@av/contracts/layers';
import { launchTileAt, type LaunchTile } from '@av/contracts/launch-file';
import { DEFAULT_MODEL } from '@av/contracts/model-options';
import { renderedFrames } from '@av/contracts/publication';
import { cloudBaseM } from '@av/contracts/units';
import { appLink, autoPicker, basis, covers, hourOf, localTime, NOT_ASSESSED, round, today, weekday, type Api, type Options, type Place } from './forecast.ts';
import { distanceKm, nearbyLaunches, spot, spotOf, type NearLaunch } from './launches.ts';
import { ATTRIBUTION } from './resolve.ts';
import type { LaunchClient } from './upstream.ts';

type FindApi = Api & Pick<LaunchClient, 'launchTile'>;
interface FindRequest extends Place {
  readonly radius_km?: number;
  readonly date?: string;
  readonly days?: number;
  readonly goal?: 'soaring' | 'mellow';
  readonly country?: string;
}

/** Launches listed a day; tiles one call may read, nearest first, which leaves the rest of its requests for runs and retries; and how many it unpacks at once. */
const LISTED = 5, TILE_BUDGET = 130, TILE_READS = 4;
/** Launches this close share their weather: the best one is listed. */
const SAME_PLACE_KM = 3;
/** The model's ground this far from the launch leaves its wind uncertain. */
const GROUND_GAP_M = 300;
/** Less lift than this above launch leaves little room to soar. */
const LOW_LIFT_M = 300;
/** Runs tried for a launch file, newest first. */
const RUNS_TRIED = 3;
/** No further tile is asked for after this long: a chat client gives up on a slow answer. */
const READ_MS = 25_000;
/** What "mellow" means here: the limits students, tandem pilots and calm-air pilots often fly by. */
const MELLOW = { windKmh: 15, gustKmh: 20, climbMps: 1.2 };
const FIND_NOT_ASSESSED = [...NOT_ASSESSED.filter(item => item !== 'launch-fit'), 'sheared-climb', 'ridge-lift'];
/** Below this the app's visibility map marks the air as reduced. */
const LOW_VISIBILITY_M = 5_000;
/** Below this fog, or heavy rain or snow, hides the ground: such an hour never speaks for a window that has a clearer one. */
const FOG_M = 1_500;
/** The launch check's reasons whose names a hazard or `not_assessed` already uses, with its own lower limits. */
const LAUNCH_LIMIT: Readonly<Record<string, string>> = { 'strong-wind': 'wind-over-launch-limit', gusts: 'gusts-over-launch-limit', 'wind-aloft': 'wind-aloft-over-launch-limit', lee: 'wind-aloft-from-behind' };
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** Runs `work` over `items`, `TILE_READS` at a time: a full tile takes megabytes to unpack. */
async function eachOf<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: TILE_READS }, async () => { for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item); }));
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

/** The frames of `date` a run maps hourly or has as outlook points, as the `point` tool sorts them, with their times; `tail` holds a map day's three-hourly points past the hourly map. */
function dayFrames({ manifest }: PinnedBuild, date: string, timeZone: string) {
  const mapped = new Set(renderedFrames(manifest).map(frame => frame.id));
  const day = classifyForecastDays(manifest.frames, index => mapped.has(manifest.frames[index]!.id), timeZone).find(row => row.day === date);
  const timed = (list: readonly number[]) => new Map(list.map(at => [at, Date.parse(manifest.frames[at]!.validTime)]));
  if (!day || day.kind === 'dropped') return null;
  return day.kind === 'map' ? { kind: day.kind, frames: timed(day.map), tail: timed(day.tail) } : { kind: day.kind, frames: timed([...day.map, ...day.tail]), tail: timed([]) };
}
type DayFrames = NonNullable<ReturnType<typeof dayFrames>>;
const lastFrame = (day: DayFrames) => Math.max(...day.frames.values());

/** One launch hour: `point`'s hour, the launch fit, and why the hour is out (null: it counts towards a window). */
function launchHour(launch: NearLaunch, { frame, aloft }: ReturnType<typeof launchTileHours>[number], build: PinnedBuild, timeZone: string, mapped: boolean, mellow: boolean, uncertain: boolean, now: number) {
  const card = pointCardValues(frame, build, { aloft }), hour = hourOf(frame, build, timeZone, mapped, now, card);
  const ground = card.windMps !== null && card.windFromDeg !== null ? { mps: card.windMps, fromDeg: card.windFromDeg } : null;
  // An outlook hour has neither launch gust nor top of lift: its fit is direction and mean wind alone, and `checked` stays unknown.
  const { fit, reason } = assessLaunchFit(launch, ground, aloft, mapped ? card.launchGustKmh : 0);
  // The check calls an estimated facing cross whatever the wind: only a wind off the good sectors comes from the side.
  const fromSide = fit === FIT_CROSS && sectorLevel(launch.wind!, Math.round(ground!.fromDeg / 45) % 8) !== 2;
  const gusty = mapped && (card.launchGustKmh ?? 0) >= GUST_CROSS_KMH;
  // Calm air still needs the wind aloft read.
  const suits = fromSide ? 'cross' as const : fit === FIT_ON || fit === FIT_CROSS ? reason
    : (reason === 'calm' || reason === 'any-direction') && aloft ? reason : null;
  const liftAboveM = launch.altitude === undefined || card.liftMslM === null ? null : card.liftMslM - launch.altitude;
  const offWind = fit === FIT_OFF || reason === 'light-tailwind' ? LAUNCH_LIMIT[reason] ?? reason : reason === 'estimated' ? 'tailwind' as const : 'unchecked' as const;
  // Weak air has no usable lift, yet cumulus can still stand on the hill: its base is read apart from the lift.
  const { 'surface-lcl-msl': lcl, 'thermal-velocity': thermal, visibility } = frame.layers, baseM = cloudBaseM(lcl?.status === 'valid' ? lcl.value : null, thermal?.support ?? 0);
  const inCloud = launch.altitude !== undefined && baseM !== null && baseM <= launch.altitude;
  /** No lift is a reading; a lift, or a cumulus base, that was not read is not. */
  const liftUnread = mapped && (thermal?.status !== 'valid' && thermal?.status !== 'no-usable-lift' || !card.noLift && card.liftMslM === null || !!(thermal.support & CLOUD_SUPPORT_MASK) && baseM === null);
  /** Mellow air is under every limit, and where the launch stands clear of the model's ground so is the wind 750 m up. */
  const mellowOut = () => {
    const warned = hour.advisories.find(id => id === 'storm-risk' || id === 'wet') ?? hour.cautions?.[0];
    if (warned) return warned;
    return card.windMps! * 3.6 < MELLOW.windKmh && (card.gustMps ?? card.windMps!) * 3.6 < MELLOW.gustKmh && (card.climbMps ?? 0) < MELLOW.climbMps
      && !(uncertain && aloft!.mps * 3.6 >= MELLOW.windKmh) ? null : 'above-mellow-limits';
  };
  const out = hour.checked === 'warning' ? hour.hazards[0] ?? 'warning'
    : suits === null ? offWind : mapped && hour.checked === 'unknown' || liftUnread ? 'unchecked' : inCloud ? 'cloudbase-below-launch' : mellow ? mellowOut()
      : hour.stars === null ? 'unchecked' : !hour.stars || mapped && card.noLift ? 'no-soarable-lift' : liftAboveM !== null && liftAboveM <= 0 ? 'lift-below-launch' : null;
  return { hour, ms: Date.parse(frame.validTime), validTime: frame.validTime, suits, crossing: fit === FIT_CROSS || gusty, fromSide, gusty, out, liftAboveM,
    baseAboveM: launch.altitude === undefined || baseM === null ? null : baseM - launch.altitude, visibilityM: visibility?.status === 'valid' ? visibility.value : null,
    /** An outlook hour counts without its climb and top of lift, so it says when they were not read. */
    unread: mapped || card.noLift ? [] : [...thermal?.status !== 'valid' && thermal?.status !== 'no-usable-lift' ? ['climb'] : [], ...card.liftMslM === null ? ['lift-top'] : []] };
}
type LaunchHour = ReturnType<typeof launchHour>;

const most = (values: readonly (number | null | undefined)[]) => values.reduce<number | null>((best, value) => value != null && (best === null || value > best) ? value : best, null);
const least = (values: readonly (number | null)[]) => { const read = values.filter(value => value !== null); return read.length ? Math.min(...read) : null; };
const lowVisibility = ({ visibilityM }: LaunchHour) => visibilityM !== null && visibilityM < LOW_VISIBILITY_M;
const union = <T>(hours: readonly LaunchHour[], pick: (hour: LaunchHour['hour']) => readonly T[] | undefined) => [...new Set(hours.flatMap(({ hour }) => pick(hour) ?? []))];

/** A run of usable hours, as one fact each, and its place in the ranking. */
function windowOf(hours: readonly LaunchHour[], before: LaunchHour | undefined, after: LaunchHour | undefined, uncertain: boolean, mellow: boolean, mapped: boolean, cut: boolean) {
  const facts = hours.map(({ hour }) => hour), seeing = hours.filter(({ visibilityM }) => visibilityM === null || visibilityM >= FOG_M), ranked = seeing.length ? seeing : hours;
  const stars = ranked.map(({ hour }) => hour.stars ?? 0).sort((a, b) => b - a), calmness = ({ hour }: LaunchHour) => hour.wind_10m.gust_mps ?? hour.wind_10m.mps ?? Infinity;
  const best = ranked.reduce((a, b) => (mellow ? calmness(b) < calmness(a) : ((b.hour.stars ?? 0) - (a.hour.stars ?? 0) || (b.hour.climb_mps ?? 0) - (a.hour.climb_mps ?? 0)) > 0) ? b : a);
  const at = (keep: (hour: LaunchHour) => boolean) => hours.filter(keep).flatMap(({ hour }) => hour.local_time ?? []), visibility = least(hours.map(hour => hour.visibilityM));
  const seen = visibility !== null && visibility < LOW_VISIBILITY_M ? { min_visibility_m: round(visibility, -1) } : {};
  const rated = facts.some(hour => hour.stars !== null);
  const cautions = union(hours, hour => hour.cautions), advisories = union(hours, hour => hour.advisories), lowCloud = facts.some(hour => hour.low_cloud);
  const wind = most(facts.map(hour => hour.wind_10m.mps)), liftAboveM = most(hours.map(hour => hour.liftAboveM)), baseAboveM = least(hours.map(hour => hour.baseAboveM));
  const demerits = [best.crossing || hours.filter(hour => hour.crossing).length * 2 >= hours.length, uncertain, cautions.length > 0, advisories.length > 0, lowCloud, hours.some(lowVisibility), before?.hour.checked === 'warning' || after?.hour.checked === 'warning',
    // Calm air needs no lift, but room under the cloud.
    (mellow ? baseAboveM : liftAboveM) !== null && (mellow ? baseAboveM : liftAboveM)! < LOW_LIFT_M].filter(Boolean).length / 2;
  return {
    score: (mellow ? Math.min(seeing.length, 4) / 2 + 1 - (wind ?? 0) * 3.6 / MELLOW.windKmh : mapped ? (stars[0]! + (stars[1] ?? 0)) / 2 : stars[0]!) - demerits,
    ms: best.ms, validTime: best.validTime, hours: hours.length,
    shown: mapped ? {
      from: facts[0]!.local_time, to: facts.at(-1)!.local_time, hours: hours.length, best_hour: best.hour.local_time, stars: rated ? stars[0]! : null, launch_fit: best.suits, cross_hours: at(hour => hour.fromSide), gusty_hours: at(hour => hour.gusty),
      wind_10m: { from_deg: best.hour.wind_10m.from_deg, max_mps: wind, max_gust_mps: most(facts.map(hour => hour.wind_10m.gust_mps)) },
      max_wind_750m_mps: most(facts.map(hour => hour.wind_750m_above_model_ground?.mps)),
      max_climb_mps: most(facts.map(hour => hour.climb_mps)),
      max_lift_top_msl_m: most(facts.map(hour => hour.lift_top_msl_m)), max_lift_above_launch_m: round(liftAboveM), min_cloudbase_above_launch_m: round(baseAboveM),
      cautions, advisories, ...(lowCloud ? { low_cloud: true } : {}), ...seen,
      ...(before?.out ? { hour_before: before.out } : {}), ...(cut ? { hour_after: 'hourly-forecast-ends' } : after?.out ? { hour_after: after.out } : {})
    } : {
      // Three-hourly outlook points make no window: the best one stands for the day.
      local_time: best.hour.local_time, stars: rated ? wholeStars(stars[0]!) : null, launch_fit: best.suits, wind_10m: { from_deg: best.hour.wind_10m.from_deg, mps: best.hour.wind_10m.mps },
      cautions, advisories, ...(lowCloud ? { low_cloud: true } : {}), ...seen, missing_checks: [...best.hour.missing_checks, ...best.unread]
    }
  };
}

/** What kept a launch out: the cause of most of its hours from 11:00 to 17:00, or of those left. */
function cause(hours: readonly LaunchHour[], over: boolean): string {
  const midday = hours.filter(({ hour }) => (hour.local_time ?? '') >= '11:00' && (hour.local_time ?? '') <= '17:00'), counts = new Map<string, number>();
  for (const { out } of midday.length ? midday : hours) if (out) counts.set(out, (counts.get(out) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (over ? 'no-daylight-left' : 'unchecked');
}

/** How far an hour is past the mellow limits: its worst share of one. */
const strain = ({ hour }: LaunchHour) => Math.max((hour.wind_10m.mps ?? Infinity) * 3.6 / MELLOW.windKmh, (hour.wind_10m.gust_mps ?? 0) * 3.6 / MELLOW.gustKmh, (hour.climb_mps ?? 0) / MELLOW.climbMps);
/** How near an hour without a window is to one: no hazard, then wind that suits, then the gentlest for mellow, or stars and the least gust. */
const nearness = (a: LaunchHour, b: LaunchHour, mellow: boolean) => Number(a.hour.checked === 'warning') - Number(b.hour.checked === 'warning') || Number(a.suits === null) - Number(b.suits === null)
  || (mellow ? strain(a) - strain(b) : (b.hour.stars ?? 0) - (a.hour.stars ?? 0) || (a.hour.wind_10m.gust_mps ?? Infinity) - (b.hour.wind_10m.gust_mps ?? Infinity));

/** One launch on one day, cut down to what an answer may show: a large radius judges thousands. */
function judge(launch: NearLaunch, tile: LaunchTile, index: number, build: PinnedBuild, day: DayFrames, timeZone: string, light: ReturnType<typeof siteDay>, mellow: boolean, now: number) {
  const mapped = day.kind === 'map', lastMapped = lastFrame(day), dark = light.sun !== null && light.sun.sunset <= now;
  const groundM = Number.isNaN(tile.groundM[index]!) ? null : tile.groundM[index]!;
  const uncertain = groundM === null || launch.altitude === undefined || Math.abs(groundM - launch.altitude) > GROUND_GAP_M;
  const hours = launchTileHours(tile, index, build, at => { const ms = day.frames.get(at) ?? day.tail.get(at); return ms !== undefined && !dark && light.daylight(ms) && ms + 3_600_000 > now; })
    .map(hour => {
      const tail = day.tail.size > 0 && Date.parse(hour.frame.validTime) > lastMapped, judged = launchHour(launch, hour, build, timeZone, mapped && !tail, mellow, uncertain, now);
      // A point past the hourly map opens no window, yet its storm is the pilot's to know.
      return tail ? { ...judged, out: judged.out ?? 'unchecked' } : judged;
    });
  const windows: ReturnType<typeof windowOf>[] = [];
  for (let from = 0, to = 0; from < hours.length; from = to + 1) {
    to = from;
    if (hours[from]!.out !== null) continue;
    while (mapped && hours[to + 1]?.out === null && hours[to + 1]!.ms - hours[to]!.ms <= 3_600_000) to++;
    windows.push(windowOf(hours.slice(from, to + 1), hours[from - 1], hours[to + 1], uncertain, mellow, mapped, hours[to]!.ms === lastMapped && light.daylight(lastMapped + 3_600_000)));
  }
  const times = (keep: (hour: LaunchHour) => boolean) => hours.filter(keep).flatMap(({ hour }) => hour.local_time ?? []);
  // The whole day's, in a window or not: what stands an hour past the window is still the pilot's to know.
  const byId = (pick: (hour: LaunchHour['hour']) => readonly string[] | undefined) => Object.fromEntries(union(hours, pick).map(id => [id, times(({ hour }) => !!pick(hour)?.includes(id))]));
  return {
    launch, groundM: round(groundM), uncertain, sunset: light.sun && localTime(light.sun.sunset, timeZone),
    /** Nothing of the day could be checked, as past the edge of a regional model's stars: the global model may. */
    unread: hours.length > 0 && hours.every(({ out }) => out === 'unchecked'), windows: windows.sort((a, b) => b.score - a.score || b.hours - a.hours).slice(0, 2), keptOut: windows.length ? null : cause(hours, dark || !light.sun),
    hazardHours: byId(hour => hour.hazards), cautionHours: byId(hour => hour.cautions), advisoryHours: byId(hour => hour.advisories), lowCloudHours: times(({ hour }) => !!hour.low_cloud),
    lowVisibilityHours: times(lowVisibility), visibilityRead: hours.length ? hours.some(({ visibilityM }) => visibilityM !== null) : null,
    uncheckedHours: times(({ hour, out }) => hour.checked === 'unknown' || out === 'unchecked'),
    nearest: windows.length ? undefined : [...hours].sort((a, b) => nearness(a, b, mellow))[0]
  };
}
type Judged = ReturnType<typeof judge>;

const directions = ({ wind = 0, windEstimated }: NearLaunch) => {
  const level = (wanted: number) => COMPASS.filter((_, sector) => sectorLevel(wind, sector) === wanted);
  return { good: level(2), possible: level(1), ...(windEstimated ? { estimated_from_terrain: true } : {}) };
};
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

/** One run's launches on one day, best first. */
function group(build: PinnedBuild, date: string, day: DayFrames, judged: readonly Judged[], place: Place, timeZone: string, mellow: boolean, appOrigin: string) {
  const usable = judged.filter(item => item.windows.length).sort((a, b) => b.windows[0]!.score - a.windows[0]!.score || b.windows[0]!.hours - a.windows[0]!.hours || a.launch.distanceKm - b.launch.distanceKm);
  const listed: { item: Judged; also: NearLaunch[] }[] = [];
  for (const item of usable) {
    const near = listed.find(other => distanceKm(other.item.launch, item.launch) <= SAME_PLACE_KM);
    if (near) near.also.push(item.launch); else if (listed.length < LISTED) listed.push({ item, also: [] });
  }
  const outlook = day.kind === 'outlook', light = siteDay(date, timeZone, place), last = lastFrame(day), short = !outlook && light.daylight(last + 3_600_000), lit = [...day.frames.values()].filter(light.daylight).length;
  // Nothing usable anywhere: the hour nearest to it says how bad the day is.
  const closest = usable.length ? undefined : judged.reduce<Judged | undefined>((best, item) => item.nearest && (!best || nearness(item.nearest, best.nearest!, mellow) < 0) ? item : best, undefined), hour = closest?.nearest?.hour;
  return {
    run: build.manifest.buildId, model: build.manifest.model, kind: outlook ? 'early_look' : 'map', ...(short || lit < expectedDaylight(light, build) ? { partial_day: true } : {}), ...(short ? { hourly_until: localTime(last, timeZone) } : {}), ...(judged.some(item => item.visibilityRead === false) && !judged.some(item => item.visibilityRead) ? { visibility_unread: true } : {}),
    launches_read: judged.length, launches_with_window: usable.length,
    kept_out: tally(judged.flatMap(({ keptOut }) => keptOut ?? [])), launches_with_hazard_hours: tally(judged.flatMap(({ hazardHours, advisoryHours }) => [...Object.keys(hazardHours), ...'storm-risk' in advisoryHours ? ['storm-risk'] : []])),
    launches: listed.map(({ item, also }) => ({
      ...launchFacts(item, timeZone, light.start), wind_directions: directions(item.launch), also_within_3_km: also.slice(0, 5).map(launch => ({ name: launch.name, good: directions(launch).good, ...(launch.windEstimated ? { estimated_from_terrain: true } : {}) })),
      ...(outlook ? { early_look: item.windows[0]!.shown } : { windows: [...item.windows].sort((a, b) => a.ms - b.ms).map(window => window.shown) }),
      hazard_hours: item.hazardHours, caution_hours: item.cautionHours, advisory_hours: item.advisoryHours, low_cloud_hours: item.lowCloudHours, low_visibility_hours: item.lowVisibilityHours, unchecked_hours: item.uncheckedHours,
      ...appLink(appOrigin, build, item.launch, item.windows[0]!.validTime)
    })),
    ...(closest && hour ? { closest_hour: { ...launchFacts(closest, timeZone, light.start), local_time: hour.local_time, kept_out: closest.nearest!.out, stars: hour.stars, climb_mps: hour.climb_mps, wind_10m: hour.wind_10m, wind_750m_above_model_ground: hour.wind_750m_above_model_ground,
      hazards: hour.hazards, cautions: hour.cautions ?? [], advisories: hour.advisories, ...(hour.low_cloud ? { low_cloud: true } : {}), missing_checks: hour.missing_checks } } : {})
  };
}

/** One day to read from a run: all launches asked for, or `only` those another model has no forecast for. */
interface DayRead { readonly build: PinnedBuild; readonly date: string; readonly day: DayFrames; readonly only?: ReadonlySet<NearLaunch>; readonly judged: Judged[]; readonly missing: Set<NearLaunch> }

/** The `find` tool: the named launches around a place, ranked for each asked day by the window the forecast gives them. */
export async function findLaunches(api: FindApi, request: FindRequest, { appOrigin, now: clock, signal }: Options) {
  const place = { lat: request.lat, lon: request.lon }, now = clock(), zone = resolveSiteTimeZone(place.lat, place.lon), timeZone = zone.timeZone, localToday = today(now, timeZone);
  const radius = request.radius_km ?? 200, mellow = request.goal === 'mellow', dates = [request.date ?? localToday];
  while (dates.length < (request.days ?? 3)) dates.push(nextDay(dates.at(-1)!));
  const { launches: near, nearest } = await nearbyLaunches(appOrigin, place, radius, request.country?.toUpperCase(), signal);
  // A closed launch has no direction either, so one without is counted and never suggested.
  const known = near.filter(launch => launch.wind && !paraglidingExcludedName(launch.name)), first = tilesOf(known)[0];
  const head = {
    now_utc: new Date(now).toISOString(),
    place: { ...place, time_zone: timeZone, time_zone_is_utc_fallback: zone.isUtcFallback, today: localToday },
    goal: mellow ? 'mellow' : 'soaring', radius_km: radius, country: request.country?.toUpperCase() ?? null, launches_in_radius: near.length, launches_without_direction: near.length - known.length, attribution: ATTRIBUTION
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
  const pick = autoPicker(api, place, signal, clock), tried = new Map<string, PinnedBuild | null>(), runs = new Map<string, { build: PinnedBuild; superseded: boolean }>();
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
  const readRun = async (days: readonly DayRead[]) => {
    const { build } = days[0]!, wanted = known.filter(launch => days.some(({ only }) => !only || only.has(launch)));
    const miss = (launches: readonly NearLaunch[]) => { for (const { only, missing } of days) for (const launch of launches) if (!only || only.has(launch)) missing.add(launch); };
    const inside = wanted.filter(launch => covers(build.manifest.model, launch)), members = groupBy(inside, tileOf), tiles = tilesOf(inside);
    miss(wanted.filter(launch => !covers(build.manifest.model, launch)));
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
      if (typeof tile === 'string') { miss(here); return; }
      const rows = new Map(Array.from({ length: tile.latE5.length }, (_, i) => [spot(tile.latE5[i]!, tile.lonE5[i]!), i]));
      for (const launch of here) {
        const row = rows.get(spotOf(launch));
        if (row === undefined) { miss([launch]); continue; }
        for (const { date, day, only, judged, missing } of days) {
          if (only && !only.has(launch)) continue;
          const item = judge(launch, tile, row, build, day, timeZone, daylight(date, launch), mellow, now);
          if (item.unread && build.manifest.model !== DEFAULT_MODEL) missing.add(launch); else judged.push(item);
        }
      }
    });
  };

  // Asked for together, since each day waits on the same few reads; a failure is that day's to report.
  const picks = new Map((late() ? [] : dates).filter(date => date >= localToday).map(date => [date, pick(date, timeZone)] as const));
  for (const pending of picks.values()) pending.catch(() => {});
  const plans: { date: string; state: 'past' | 'out_of_horizon' | 'not_ready' | 'unread' | 'read'; own?: DayRead; rest?: DayRead }[] = [];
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
    plans.push(own && typeof own !== 'string' ? { date, state: 'read', own } : { date, state: date < localToday ? 'past' : own === 'not_ready' && lostRun ? 'unread' : own ?? 'out_of_horizon' });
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
      groups: groups.map(({ build, day, judged }) => group(build, date, day, judged, place, timeZone, mellow, appOrigin)) };
  });
  return {
    ...head,
    runs: Object.fromEntries([...runs].map(([id, { build, superseded }]) => [id, { ...basis(build, now), ...(superseded ? { newer_run_available: true } : {}) }])),
    not_assessed: FIND_NOT_ASSESSED,
    days
  };
}
