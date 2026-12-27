import { classifyForecastDays, launchTileHours, nextDay, pointCardValues, siteDay, wholeStars, type PinnedBuild } from '@av/client';
import { assessLaunchFit, FIT_CROSS, FIT_OFF, FIT_ON, sectorLevel } from '@av/client/launch-fit';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { launchTileAt, type LaunchTile } from '@av/contracts/launch-weeks';
import { DEFAULT_MODEL } from '@av/contracts/model-options';
import { renderedFrames } from '@av/contracts/publication';
import { appLink, autoPicker, basis, hourOf, NOT_ASSESSED, round, today, weekday, type Api, type Options, type Place } from './forecast.ts';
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

/** Launches listed a day, and tiles read of one run: the nearest are read first. */
const LISTED = 5, MAX_TILES = 60, TILE_READS = 4;
/** Launches this close share their weather: the best one is listed. */
const SAME_PLACE_KM = 3;
/** The model's ground this far from the launch leaves its wind uncertain. */
const GROUND_GAP_M = 300;
/** Runs tried for a launch file, newest first. */
const RUNS_TRIED = 3;
/** What "mellow" means here: the limits students, tandem pilots and calm-air pilots often fly by. */
const MELLOW = { windKmh: 15, gustKmh: 20, climbMps: 1.2 };
const FIND_NOT_ASSESSED = [...NOT_ASSESSED.filter(item => item !== 'launch-fit'), 'sheared-climb', 'ridge-lift'];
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

/** The newest run of `latest`'s model that has its launch file and still reaches the day, or null. `tried` keeps each run it opened, null for one without a file. */
async function runWithLaunches(api: FindApi, latest: PinnedBuild, tile: Tile, reaches: (build: PinnedBuild) => boolean, tried: Map<string, PinnedBuild | null>, signal: AbortSignal): Promise<PinnedBuild | null> {
  const { model, buildId } = latest.manifest;
  const older = (latest.retained ?? []).map(row => row.buildId).filter(id => id < buildId).sort().reverse().slice(0, RUNS_TRIED - 1);
  for (const id of [buildId, ...older]) {
    let build = tried.get(id);
    if (build === undefined) {
      const opened = id === buildId ? latest : await api.run(model, id, { signal });
      tried.set(id, build = await api.launchTile(opened, ...tile, signal) === 'not-ready' ? null : opened);
    }
    if (build && reaches(build)) return build;
  }
  return null;
}

/** The frames of `date` a run maps hourly or has as outlook points, as the `point` tool sorts them. */
function dayFrames({ manifest }: PinnedBuild, date: string, timeZone: string) {
  const mapped = new Set(renderedFrames(manifest).map(frame => frame.id));
  const day = classifyForecastDays(manifest.frames, index => mapped.has(manifest.frames[index]!.id), timeZone).find(row => row.day === date);
  return day && day.kind !== 'dropped' ? { kind: day.kind, frames: new Set(day.kind === 'map' ? day.map : [...day.map, ...day.tail]) } : null;
}
type DayFrames = NonNullable<ReturnType<typeof dayFrames>>;

/** One launch hour: `point`'s hour, the launch fit, and why the hour is out (null: it counts towards a window). */
function launchHour(launch: NearLaunch, { frame, aloft }: ReturnType<typeof launchTileHours>[number], build: PinnedBuild, timeZone: string, mapped: boolean, mellow: boolean, now: number) {
  const card = pointCardValues(frame, build, { aloft }), hour = hourOf(frame, build, timeZone, mapped, now, card);
  const ground = card.windMps !== null && card.windFromDeg !== null ? { mps: card.windMps, fromDeg: card.windFromDeg } : null;
  // An outlook hour has neither launch gust nor top of lift: its fit is direction and mean wind alone, and `checked` stays unknown.
  const { fit, reason } = assessLaunchFit(launch, ground, aloft, mapped ? card.launchGustKmh : 0);
  // A caution takes a launch off "on", as it does on the app's map.
  const suits = fit === FIT_ON ? hour.cautions ? 'cross' as const : 'on' as const : fit === FIT_CROSS ? 'cross' as const
    : reason === 'calm' || reason === 'any-direction' ? reason : null;
  const liftAboveM = launch.altitude === undefined || card.liftMslM === null ? null : card.liftMslM - launch.altitude;
  const gustMps = card.gustMps ?? card.windMps;
  const out = hour.checked === 'warning' ? hour.hazards[0] ?? 'warning'
    : suits === null ? fit === FIT_OFF ? reason : reason === 'estimated' ? 'tailwind' : reason
      : mapped && hour.checked === 'unknown' ? 'unchecked'
        : mellow ? card.windMps! * 3.6 < MELLOW.windKmh && gustMps! * 3.6 < MELLOW.gustKmh && (card.climbMps ?? 0) < MELLOW.climbMps ? null : 'above-mellow-limits'
          : !hour.stars || mapped && card.liftMslM === null ? 'no-soarable-lift' : liftAboveM !== null && liftAboveM <= 0 ? 'lift-below-launch' : null;
  return { hour, ms: Date.parse(frame.validTime), validTime: frame.validTime, suits, out, liftAboveM };
}
type LaunchHour = ReturnType<typeof launchHour>;

const most = (values: readonly (number | null | undefined)[]) => values.reduce<number | null>((best, value) => value != null && (best === null || value > best) ? value : best, null);

/** A run of usable hours, as one fact each, and its place in the ranking. */
function windowOf(hours: readonly LaunchHour[], before: LaunchHour | undefined, after: LaunchHour | undefined, uncertain: boolean, mellow: boolean) {
  const facts = hours.map(({ hour }) => hour), stars = facts.map(hour => hour.stars ?? 0).sort((a, b) => b - a);
  const best = hours.reduce((a, b) => (b.hour.stars ?? 0) > (a.hour.stars ?? 0) ? b : a);
  const cautions = [...new Set(facts.flatMap(hour => hour.cautions ?? []))], advisories = [...new Set(facts.flatMap(hour => hour.advisories))];
  const wind = most(facts.map(hour => hour.wind_10m.mps));
  const demerits = [best.suits === 'cross', uncertain, cautions.length > 0 || advisories.includes('storm-risk')].filter(Boolean).length / 2;
  return {
    best, demerits,
    score: (mellow ? Math.min(hours.length, 4) / 2 + 1 - (wind ?? 0) * 3.6 / MELLOW.windKmh : (stars[0]! + (stars[1] ?? 0)) / 2) - demerits,
    shown: {
      from: facts[0]!.local_time, to: facts.at(-1)!.local_time, hours: hours.length, best_hour: best.hour.local_time, stars: stars[0]!, launch_fit: best.suits,
      wind_10m: { from_deg: best.hour.wind_10m.from_deg, max_mps: wind, max_gust_mps: most(facts.map(hour => hour.wind_10m.gust_mps)) },
      max_wind_750m_mps: most(facts.map(hour => hour.wind_750m_above_model_ground?.mps)),
      max_climb_mps: most(facts.map(hour => hour.climb_mps)),
      max_lift_top_msl_m: most(facts.map(hour => hour.lift_top_msl_m)),
      max_lift_above_launch_m: round(most(hours.map(hour => hour.liftAboveM))),
      cautions, advisories,
      ...(facts.some(hour => hour.low_cloud) ? { low_cloud: true } : {}),
      ...(before?.out ? { hour_before: before.out } : {}), ...(after?.out ? { hour_after: after.out } : {})
    }
  };
}

/** One launch on one day: its windows, or what kept it out. */
function judge(launch: NearLaunch, tile: LaunchTile, index: number, build: PinnedBuild, date: string, day: DayFrames, timeZone: string, mellow: boolean, now: number) {
  const light = siteDay(date, timeZone, launch), { frames } = build.manifest, mapped = day.kind === 'map';
  const hours = launchTileHours(tile, index, build, at => { const ms = Date.parse(frames[at]!.validTime); return day.frames.has(at) && light.daylight(ms) && ms + 3_600_000 > now; })
    .map(hour => launchHour(launch, hour, build, timeZone, mapped, mellow, now));
  const groundM = Number.isNaN(tile.groundM[index]!) ? null : tile.groundM[index]!;
  const uncertain = groundM === null || launch.altitude === undefined || Math.abs(groundM - launch.altitude) > GROUND_GAP_M;
  const windows: ReturnType<typeof windowOf>[] = [];
  for (let from = 0, to = 0; from < hours.length; from = to + 1) {
    to = from;
    if (hours[from]!.out !== null) continue;
    while (mapped && hours[to + 1]?.out === null && hours[to + 1]!.ms - hours[to]!.ms <= 3_600_000) to++;
    windows.push(windowOf(hours.slice(from, to + 1), hours[from - 1], hours[to + 1], uncertain, mellow));
  }
  windows.sort((a, b) => b.score - a.score || b.shown.hours - a.shown.hours);
  return { launch, groundM: round(groundM), uncertain, hours, windows };
}
type Judged = ReturnType<typeof judge>;

/** What kept a launch out: the cause of most of its hours from 11:00 to 17:00, or of those left. */
function cause({ hours }: Judged): string {
  const midday = hours.filter(({ hour }) => (hour.local_time ?? '') >= '11:00' && (hour.local_time ?? '') <= '17:00'), counts = new Map<string, number>();
  for (const { out } of midday.length ? midday : hours) if (out) counts.set(out, (counts.get(out) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'day-over';
}

const directions = ({ wind = 0, windEstimated }: NearLaunch) => {
  const level = (wanted: number) => COMPASS.filter((_, sector) => sectorLevel(wind, sector) === wanted);
  return { good: level(2), possible: level(1), ...(windEstimated ? { estimated_from_terrain: true } : {}) };
};

/** One run's launches on one day, best first. */
function group(build: PinnedBuild, day: DayFrames, judged: readonly Judged[], appOrigin: string) {
  const usable = judged.filter(item => item.windows.length).sort((a, b) => b.windows[0]!.score - a.windows[0]!.score || b.windows[0]!.shown.hours - a.windows[0]!.shown.hours || a.launch.distanceKm - b.launch.distanceKm);
  const listed: { item: Judged; also: number }[] = [];
  for (const item of usable) {
    const near = listed.find(other => distanceKm(other.item.launch, item.launch) <= SAME_PLACE_KM);
    if (near) near.also++; else if (listed.length < LISTED) listed.push({ item, also: 0 });
  }
  const kept = new Map<string, number>();
  for (const item of judged) if (!item.windows.length) { const why = cause(item); kept.set(why, (kept.get(why) ?? 0) + 1); }
  // Nothing usable anywhere: the hour nearest to it, with the least gust, says how bad the day is.
  const closest = usable.length ? undefined : judged.flatMap(({ launch, hours }) => hours.map(hour => ({ launch, ...hour })))
    .sort((a, b) => Number(a.hour.checked === 'warning') - Number(b.hour.checked === 'warning') || Number(a.suits === null) - Number(b.suits === null)
      || (b.hour.stars ?? 0) - (a.hour.stars ?? 0) || (a.hour.wind_10m.gust_mps ?? Infinity) - (b.hour.wind_10m.gust_mps ?? Infinity))[0];
  const outlook = day.kind === 'outlook';
  return {
    run: build.manifest.buildId, model: build.manifest.model,
    launches_read: judged.length, launches_with_window: usable.length,
    ...(kept.size ? { kept_out: Object.fromEntries([...kept].sort((a, b) => b[1] - a[1])) } : {}),
    launches: listed.map(({ item: { launch, groundM, uncertain, hours, windows }, also }) => {
      const times = (keep: (hour: LaunchHour) => boolean) => hours.filter(keep).flatMap(({ hour }) => hour.local_time ?? []), best = windows[0]!.best;
      return {
        name: launch.name, region: launch.region, country: launch.country, lat: launch.lat, lon: launch.lon, distance_km: Math.round(launch.distanceKm),
        altitude_msl_m: launch.altitude ?? null, model_ground_m: groundM, ...(uncertain ? { launch_wind_uncertain: true } : {}),
        wind_directions: directions(launch), ...(also ? { also_within_3_km: also } : {}),
        // Three-hourly outlook points make no window: the best one stands for the day.
        ...(outlook ? { early_look: { local_time: best.hour.local_time, stars: wholeStars(best.hour.stars ?? 0), launch_fit: best.suits, wind_10m: { from_deg: best.hour.wind_10m.from_deg, mps: best.hour.wind_10m.mps } } }
          : { windows: windows.slice(0, 2).sort((a, b) => a.best.ms - b.best.ms).map(window => window.shown) }),
        hazard_hours: times(({ hour }) => hour.checked === 'warning'), ...(outlook ? {} : { unchecked_hours: times(({ hour }) => hour.checked === 'unknown') }),
        ...appLink(appOrigin, build, launch, best.validTime)
      };
    }),
    ...(closest ? { closest_hour: { name: closest.launch.name, lat: closest.launch.lat, lon: closest.launch.lon, local_time: closest.hour.local_time, kept_out: closest.out, stars: closest.hour.stars, wind_10m: closest.hour.wind_10m, hazards: closest.hour.hazards } } : {})
  };
}

/** The `find` tool: the named launches around a place, ranked for each asked day by the window the forecast gives them. */
export async function findLaunches(api: FindApi, request: FindRequest, { appOrigin, now: clock, signal }: Options) {
  const place = { lat: request.lat, lon: request.lon }, now = clock(), zone = resolveSiteTimeZone(place.lat, place.lon), timeZone = zone.timeZone, localToday = today(now, timeZone);
  const radius = request.radius_km ?? 200, mellow = request.goal === 'mellow', dates = [request.date ?? localToday];
  while (dates.length < (request.days ?? 3)) dates.push(nextDay(dates.at(-1)!));
  const { launches: near, nearest } = await nearbyLaunches(appOrigin, place, radius, request.country?.toUpperCase(), signal);
  // A closed launch has no direction either, so one without is counted and never suggested.
  const known = near.filter(launch => launch.wind), tiles = tilesOf(known), first = tiles[0];
  const head = {
    now_utc: new Date(now).toISOString(),
    place: { ...place, time_zone: timeZone, time_zone_is_utc_fallback: zone.isUtcFallback, today: localToday },
    goal: mellow ? 'mellow' : 'soaring', radius_km: radius, launches_in_radius: near.length, launches_without_direction: near.length - known.length, attribution: ATTRIBUTION
  };
  if (!first) {
    return { ...head, days: [], runs: {} as Record<string, never>, not_assessed: [], reason: near.length ? 'no_launch_with_known_direction' : 'no_launches_in_radius',
      ...(!near.length && nearest ? { nearest_launch: { name: nearest.name, region: nearest.region, country: nearest.country, lat: nearest.lat, lon: nearest.lon, distance_km: Math.round(nearest.distanceKm) } } : {}) };
  }

  const pick = autoPicker(api, place, signal, clock), tried = new Map<string, PinnedBuild | null>(), runs = new Map<string, { build: PinnedBuild; latest: PinnedBuild }>();
  const plans: { date: string; state: 'past' | 'out_of_horizon' | 'not_ready' | 'read'; build?: PinnedBuild; day?: DayFrames; judged: Judged[]; rest: Judged[] }[] = [];
  /** The run to read for a day, noted under `runs`: `latest`, or the newest before it with a launch file. */
  const readable = async (latest: PinnedBuild, date: string) => {
    const kind = dayFrames(latest, date, timeZone)?.kind;
    if (!kind) return null;
    const build = await runWithLaunches(api, latest, first, candidate => dayFrames(candidate, date, timeZone)?.kind === kind, tried, signal);
    if (build) runs.set(build.manifest.buildId, { build, latest });
    return build ?? 'not_ready' as const;
  };
  for (const date of dates) {
    const plan = { date, judged: [], rest: [] }, latest = date < localToday ? null : await pick(date, timeZone), build = latest && await readable(latest, date);
    plans.push(date < localToday ? { ...plan, state: 'past' } : !build ? { ...plan, state: 'out_of_horizon' } : build === 'not_ready' ? { ...plan, state: build }
      : { ...plan, state: 'read', build, day: dayFrames(build, date, timeZone)! });
  }

  /** Reads `wanted` launches from `build` for its days; returns the ones the run has no forecast for. */
  const read = async (build: PinnedBuild, wanted: readonly NearLaunch[], days: readonly { date: string; day: DayFrames; into: Judged[] }[]) => {
    const missing: NearLaunch[] = [], byTile = groupBy(wanted, tileOf);
    await eachOf(tilesOf(wanted), async ([x, y]) => {
      const tile = await api.launchTile(build, x, y, signal), rows = new Map<string, number>(), members = byTile.get(`${x}/${y}`)!;
      if (typeof tile === 'string') { missing.push(...members); return; }
      for (let i = tile.latE5.length - 1; i >= 0; i--) rows.set(spot(tile.latE5[i]!, tile.lonE5[i]!), i);
      for (const launch of members) {
        const row = rows.get(spotOf(launch));
        if (row === undefined) { missing.push(launch); continue; }
        for (const { date, day, into } of days) into.push(judge(launch, tile, row, build, date, day, timeZone, mellow, now));
      }
    });
    return missing;
  };

  const inReach = new Set(tiles.slice(0, MAX_TILES).map(([x, y]) => `${x}/${y}`)), wanted = known.filter(launch => inReach.has(tileOf(launch))), unread = known.find(launch => !inReach.has(tileOf(launch)));
  const planned = plans.flatMap(plan => plan.build && plan.day ? [{ ...plan, build: plan.build, day: plan.day }] : []);
  const fallbacks = new Map<string, { build: PinnedBuild; day: DayFrames }>();
  for (const [build, own] of groupBy(planned, plan => plan.build)) {
    const missing = await read(build, wanted, own.map(({ date, day, judged }) => ({ date, day, into: judged })));
    if (!missing.length || build.manifest.model === DEFAULT_MODEL) continue;
    // Past a regional model's edge the global model reads on, as its own group: the two are never ranked together.
    const latest = await api.latest(DEFAULT_MODEL, { signal }), byRun = new Map<PinnedBuild, { date: string; day: DayFrames; into: Judged[] }[]>();
    for (const { date, rest } of own) {
      const global = await readable(latest, date), day = global && global !== 'not_ready' ? dayFrames(global, date, timeZone) : null;
      if (!day || !global || global === 'not_ready') continue;
      fallbacks.set(date, { build: global, day });
      byRun.set(global, [...byRun.get(global) ?? [], { date, day, into: rest }]);
    }
    for (const [global, days] of byRun) await read(global, missing, days);
  }

  const days = plans.map(({ date, state, build, day, judged, rest }) => {
    const base = { date, weekday: weekday(date) };
    if (!build || !day) return { ...base, kind: state };
    const fallback = fallbacks.get(date);
    return { ...base, kind: day.kind === 'map' ? 'map' : 'early_look',
      groups: [...(judged.length ? [group(build, day, judged, appOrigin)] : []), ...(fallback && rest.length ? [group(fallback.build, fallback.day, rest, appOrigin)] : [])] };
  });
  return {
    ...head,
    ...(unread ? { partial: true, radius_read_km: Math.floor(unread.distanceKm) } : {}),
    runs: Object.fromEntries([...runs].map(([id, { build, latest }]) => [id, { ...basis(build, now), ...(build === latest ? {} : { newer_run_available: true }) }])),
    not_assessed: FIND_NOT_ASSESSED,
    days
  };
}
