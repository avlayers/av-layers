import {
  ApiClient, checkedHour, classifyForecastDays, dayStars, daytime, expectedDaylight, lateRun, localMs, nativeCloud, nextDay, pointCardValues, pointHourStars,
  resolveAutoBuild, runCycle, siteDay, wholeStars, zoneClock, type PinnedBuild, type PointFrame
} from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { withinGeographicBounds } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { PRODUCTS } from '@av/contracts/models';
import { DEFAULT_MODEL } from '@av/contracts/model-options';
import { renderedFrames, type CatalogModelEntry, type ModelId } from '@av/contracts/publication';

/** What the app shows as its Lift field: Auto ranks models by these, so a tool picks the model the app would. */
export const LIFT_LAYERS: readonly LayerId[] = ['usable-lift-agl', 'usable-lift-msl'];
/** Never assessed at a point. Launch fit is `find`'s; model agreement and run change arrive with later tools. */
export const NOT_ASSESSED = ['launch-fit', 'model-agreement', 'run-change', 'true-terrain', 'foehn', 'lee', 'wave', 'wind-shear-aloft', 'valley-wind', 'airspace'] as const;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PRODUCT = new Map(PRODUCTS.map(product => [product.modelId, product]));

export type Api = Pick<ApiClient, 'catalog' | 'latest' | 'run' | 'sample' | 'pointSeries' | 'profile'>;
export interface Place { readonly lat: number; readonly lon: number }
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

const value = (frame: PointFrame, layer: LayerId): number | null => {
  const cell = frame.layers[layer];
  return cell?.status === 'valid' && typeof cell.value === 'number' && Number.isFinite(cell.value) ? cell.value : null;
};
export const round = (n: number | null | undefined, digits = 0): number | null => n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** digits) / 10 ** digits;
const reading = <K extends string>(key: K, n: number | null): Partial<Record<K, number>> =>
  n === null ? {} : { [key]: n } as Record<K, number>;
export const degrees = (deg: number | null | undefined): number | null => deg == null ? null : Math.round(deg) % 360;

/**
 * One hour as the point card reads it (`pointCardValues`, without the map's 750 m override), plus the app's hour verdict.
 * An outlook hour skips the launch gust check, so it reads clear only as unknown.
 */
export function hourOf(frame: PointFrame, build: PinnedBuild, timeZone: string, mapFrame: boolean, now: number, card = pointCardValues(frame, build), dark = false) {
  const stars = card.stars, cloud = nativeCloud(frame);
  // A storm search cut short at a grid edge leaves the hour unchecked, though the app's verdict ignores it.
  const edge = !!stars?.boundaryIncomplete, verdict = stars ? checkedHour(stars) : 'unknown' as const;
  const storm = stars?.hazards.find(hazard => hazard.id === 'storm');
  return {
    local_time: localTime(Date.parse(frame.validTime), timeZone),
    valid_utc: frame.validTime,
    // The hour the pilot is in stays current until it ends.
    ...(Date.parse(frame.validTime) + 3_600_000 <= now ? { past: true } : {}),
    ...(mapFrame ? {} : { outlook: true }),
    ...(dark ? { dark: true } : {}),
    checked: (!mapFrame || edge) && verdict === 'clear' ? 'unknown' as const : verdict,
    stars: stars?.status === 'valid' ? stars.stars : null,
    limit: stars?.limit ?? null,
    hazards: stars?.hazards.map(hazard => hazard.id) ?? [],
    ...(stars?.cautions?.length ? { cautions: stars.cautions } : {}),
    ...(storm && 'level' in storm && storm.level ? { storm_level: storm.level } : {}),
    advisories: stars?.advisories ?? [],
    ...(stars?.lowCloud ? { low_cloud: true } : {}),
    missing_checks: [...stars ? stars.missing : [], ...stars?.status === 'valid' || stars?.status === 'hazard' ? [] : ['rating'], ...edge ? ['storm-neighbourhood'] : [], ...mapFrame ? [] : ['launch-gust']],
    wind_10m: { from_deg: degrees(card.windFromDeg), mps: round(card.windMps, 1), gust_mps: round(card.gustMps, 1), gust_window_h: card.gustWindowH ?? null },
    wind_750m_above_model_ground: card.aloft ? { from_deg: degrees(card.aloft.fromDeg), mps: round(card.aloft.mps, 1) } : null,
    ...card.lowBandWind ? { wind_low_band_peak: peak(card.lowBandWind) } : {},
    ...card.aloftBandWind ? { wind_climb_band_peak: peak(card.aloftBandWind) } : {},
    lift_top_msl_m: round(card.liftMslM),
    lift_top_above_model_ground_m: round(card.liftAglM),
    ceiling_is_cloudbase: card.cloudBase,
    ...(card.dryTopMslM !== undefined ? { dry_top_msl_m: round(card.dryTopMslM) } : {}),
    climb_mps: round(card.climbMps, 1),
    ...(card.noLift ? { no_lift: true } : {}),
    ...(card.sheared ? { sheared: true } : {}),
    rain_mm_h: round(value(frame, 'precip-rate'), 1),
    rain_window_h: card.precipWindowH ?? null,
    cloud_total_pct: round(value(frame, 'cloud-cover-total')),
    ...reading('cloud_low_pct', round(value(frame, 'cloud-cover-low'))),
    ...reading('cloud_mid_pct', round(value(frame, 'cloud-cover-mid'))),
    ...reading('cloud_high_pct', round(value(frame, 'cloud-cover-high'))),
    ...(cloud.regime ? { cloud_regime: cloud.regime } : {}),
    ...(cloud.capped ? { cloud_capped: true } : {}),
    ...reading('cape_jkg', round(value(frame, 'cape-jkg'))),
    ...reading('bl_convergence_mps', round(value(frame, 'bl-convergence'), 2)),
    ...reading('temp_c', round(value(frame, 'sfc-temp-c'), 1))
  };
}
type Hour = ReturnType<typeof hourOf>;

/** A day in one line per fact, to compare places before reading hours. Hours already past are left out. */
function summary(listed: readonly Hour[], outlookDay: boolean) {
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
    cu_hours: times(hour => hour.cloud_regime === 'Cu'),
    od_hours: times(hour => hour.cloud_regime === 'OD'),
    cloud_capped_hours: times(hour => hour.cloud_capped === true),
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
    max_temp_c: max(hour => hour.temp_c)
  };
}

/** A band's strongest wind, as the hour lists it. */
const peak = (band: { readonly mps: number; readonly fromDeg: number | null; readonly aglM: number }) =>
  ({ from_deg: degrees(band.fromDeg), mps: round(band.mps, 1), above_model_ground_m: round(band.aglM) });

/** HH:MM at the place, or null when its zone can't be read. */
export function localTime(ms: number, timeZone: string): string | null {
  const clock = zoneClock(ms, timeZone);
  return clock ? `${String(Math.floor(clock.minute / 60)).padStart(2, '0')}:${String(clock.minute % 60).padStart(2, '0')}` : null;
}

export const today = (now: number, timeZone: string) => zoneClock(now, timeZone)?.day ?? new Date(now).toISOString().slice(0, 10);
export const weekday = (day: string) => WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]!;

/** The build `model` names, at `run` when given. */
export const pinnedBuild = (api: Api, model: ModelId, run: string | undefined, signal: AbortSignal) =>
  run ? api.run(model, run, { signal }) : api.latest(model, { signal });

/** Whether `model`'s domain holds the place. */
export const covers = (model: ModelId, place: Place) => { const product = PRODUCT.get(model); return !product || withinGeographicBounds(place.lat, place.lon, product.bounds); };

/**
 * Auto's pick for one local day, the way the app picks for a time: at 18:00, else 13:00 when no model's map reaches 18:00.
 * Past every hourly map, the global model's outlook points reaching 13:00. Reads are shared across days.
 */
export function autoPicker(api: Api, place: Place, signal: AbortSignal, now: () => number) {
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
  return async (day: string, timeZone: string): Promise<PinnedBuild | null> => {
    for (const minute of [18 * 60, 13 * 60]) {
      const at = localMs(day, minute, timeZone);
      const pick = await resolveAutoBuild(cached, { ...place, validTimeMs: at, now, layers: LIFT_LAYERS, signal });
      if (pick) return pick.build;
    }
    const global = await cached.latest(DEFAULT_MODEL, { signal });
    return Date.parse(global.manifest.frames.at(-1)?.validTime ?? '') >= localMs(day, 13 * 60, timeZone) ? global : null;
  };
}

interface PointRequest extends Place {
  /** Site-local first day, YYYY-MM-DD; today there when absent. */
  readonly date?: string;
  readonly days?: number;
  /** Hours for one day or with the night, summaries for more, unless said. */
  readonly detail?: 'hours' | 'day';
  /** Lists the hours of the night too. */
  readonly include_night?: boolean;
  readonly model?: ModelId | 'auto';
  readonly run?: string;
}

/** The `point` tool: each asked day at a place, from Auto's model for that day or the one asked for. */
export async function pointForecast(api: Api, request: PointRequest, options: Options) {
  const place = { lat: request.lat, lon: request.lon }, now = options.now();
  const zone = resolveSiteTimeZone(place.lat, place.lon), timeZone = zone.timeZone, localToday = today(now, timeZone);
  const first = request.date ?? localToday, count = Math.min(7, Math.max(1, request.days ?? (request.include_night ? 2 : 3)));
  const dates: string[] = [first];
  while (dates.length < count) dates.push(nextDay(dates.at(-1)!));

  const future = dates.at(-1)! >= localToday;
  const asked = request.model && request.model !== 'auto' ? request.model : null, outside = !!asked && !covers(asked, place);
  const fixed = future && asked && !outside ? await pinnedBuild(api, asked, request.run, options.signal) : null;
  const pick = asked ? null : autoPicker(api, place, options.signal, options.now);
  const builds = new Map<string, PinnedBuild>(), byDate = new Map<string, PinnedBuild | null>();
  const picked = await Promise.all(dates.map(date => date < localToday || outside ? null : fixed ?? pick!(date, timeZone)));
  for (const [index, build] of picked.entries()) {
    if (build) builds.set(build.manifest.buildId, build);
    byDate.set(dates[index]!, build);
  }
  const series = new Map(await Promise.all([...builds].map(async ([id, build]) => {
    const loader = api.pointSeries(build, place, { terrain: false });
    try { return [id, (await loader.load('forecast', options.signal)).frames] as const; } finally { loader.dispose(); }
  })));
  const runs = Object.fromEntries([...builds].map(([id, build]) => [id,
    basis(build, now, series.get(id)?.find(frame => frame.profile?.modelTerrainM != null)?.profile?.modelTerrainM ?? null)]));

  const days = dates.map(date => {
    const head = { date, weekday: weekday(date) }, build = byDate.get(date) ?? null;
    if (date < localToday) return { ...head, kind: 'past' as const };
    if (outside) return { ...head, kind: 'not_covered' as const };
    if (!build) return { ...head, kind: 'out_of_horizon' as const };
    const frames = series.get(build.manifest.buildId) ?? [];
    const mapIds = new Set(renderedFrames(build.manifest).map(frame => frame.id));
    const classified = classifyForecastDays(frames, index => mapIds.has(frames[index]!.id), timeZone).find(day => day.day === date);
    const base = { ...head, run: build.manifest.buildId };
    if (!classified) return { ...base, kind: 'out_of_horizon' as const };
    if (classified.kind === 'dropped') return { ...base, kind: 'dropped' as const };
    const indices = [...classified.map, ...classified.tail].sort((a, b) => a - b);
    const figure = dayStars(indices.map(index => ({ validMs: Date.parse(frames[index]!.validTime), stars: pointHourStars(frames[index]!, build) })), timeZone);
    // Night hours decide nothing and would triple the answer: unless asked for, listed are daylight and the 06:00-21:00 the day's stars cover.
    const light = siteDay(date, timeZone, place);
    const listed = indices.filter(index => { const ms = Date.parse(frames[index]!.validTime); return light.daylight(ms) || daytime(ms, timeZone); });
    const read = (index: number) => hourOf(frames[index]!, build, timeZone, mapIds.has(frames[index]!.id), now, undefined, !light.daylight(Date.parse(frames[index]!.validTime)));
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
      summary: summary(hours, classified.kind === 'outlook'),
      ...(night ? { night_warning_hours: nightly('warning'), night_unchecked_hours: nightly('unknown') } : {}),
      ...((request.detail ?? (count === 1 || request.include_night ? 'hours' : 'day')) === 'day' ? {} : { hours: request.include_night ? indices.map(read) : hours }),
      ...appLink(options.appOrigin, build, place, linkHour.validTime)
    };
  });

  return {
    now_utc: new Date(now).toISOString(),
    place: { lat: place.lat, lon: place.lon, time_zone: timeZone, time_zone_is_utc_fallback: zone.isUtcFallback, today: localToday },
    runs,
    not_assessed: NOT_ASSESSED,
    days
  };
}

/** What every field and verdict of the answers means; the instructions point here. */
const GLOSSARY = {
  stars: '0-5 in half stars: how good the hour is for thermal soaring (climb, top of lift, wind, cloud). Ridge soaring and calm student air need the wind, gust and climb figures instead.',
  day_stars: 'The best hour from 06:00 to 21:00 local, or "hazard" when any of those hours is a hazard hour: summary.stars_by_hour shows the window around it. A number can still have warning or caution hours (storm-ring and wind/gust cautions cap an hour without making it a hazard hour): always read summary.warning_hours, hazard_hours and caution_hours. An outlook day\'s stars are rounded to whole stars.',
  checked: 'clear: every check the star rating makes was made and no hazard fired; it is not "flyable" (that needs stars, wind and climb), advisories such as storm-risk can still apply, and the not_assessed items are outside it. warning: a hazard fired. unknown: a check could not be made (missing_checks), or the hour is an outlook hour.',
  summary: 'Over the day\'s hours in daylight or from 06:00 to 21:00, not yet past: stars_by_hour (each rated hour\'s stars; hours rated hazard have none, warning hours such as storm-ring keep capped stars), clear_hours (checked clear in daylight, 0-star calm hours too), unchecked_hours, warning_hours, low_cloud_hours; hazard_hours, caution_hours and advisory_hours (each hazard, wind/gust caution or advisory and its hours); max_storm_level and the strongest or highest values (max_wind_750m_mps for a launch well above the model\'s ground).',
  dark: 'The sun is down at that clock time (present only when true): not for flying, whatever checked says, except from sunrise in the hour the sun rises in; clear_hours leaves it out. sunrise and sunset are the place\'s, left out when the local day does not hold a sunrise and then a sunset (far north or south, or a UTC fallback zone): go by dark. The summary covers daylight and 06:00-21:00; with include_night, night_warning_hours and night_unchecked_hours list the other hours a hazard fired in or a check could not be made; an hour not listed is not in that day\'s run, and a model that reaches further may have it.',
  temp_c: 'Air temperature near the model\'s ground (runs[].model_ground_m), without wind chill. A launch well above that is usually colder, or warmer above an inversion: read column at its height.',
  past: 'The hour is over (present only when true); the summary leaves it out. Today\'s stars cover the whole day; stars_rest_of_day covers the hours not yet over ("none" once 06:00-21:00 is over).',
  time_zone_is_utc_fallback: 'true: the place\'s time zone is unknown, so local_time and the 06:00-21:00 day are UTC; say so.',
  hazards: 'storm (storm_level 1 dry lightning, 2 thunderstorm, 3 thunderstorm with lightning), storm-nearby (a storm or showers within 15 km), storm-ring (a storm or showers within the 30 km ring), showers, rain (1 mm/h or more), gusts (50 km/h or more on v19 runs; 44 km/h on legacy runs), wind-low (38 km/h at 10 m or 50 km/h in the lowest 500 m, 60 km/h when shielded below a capping inversion), wind-aloft (50 km/h unshielded in the near-terrain band up to min(ridge + 500 m, max(usable top, ridge + 300 m)) or in the lower 1000 m above ridge, 45 km/h through the whole column, or 60 km/h when shielded below a capping inversion or at least 1000 m above both terrain and ridge in a deep climb). wind_low_band_peak and wind_climb_band_peak show supporting profile readings in the lowest 500 m or up to the shown lift top. The exact trigger height is unknown. Any one makes the hour a warning; softer wind and gust exceedances appear in cautions.',
  cautions: 'Sub-hazard wind and gust warnings (including sub-hazard wind or 36-49.9 km/h gusts accompanying another hazard; present only when at least one fired): gusts (36 to under 50 km/h), wind-low (lowest 500 m capping stars to 1 star, reaching the 36-45 km/h gale caution, or 50-59 km/h shielded below a capping inversion), wind-aloft (ridge or climb wind capping stars to 1 star, reaching the 36-45 km/h gale caution, or 50-59 km/h shielded below a capping inversion or at least 1000 m above both terrain and ridge in a deep climb). Always pass cautions on alongside hazards.',
  advisories: 'unstable (lively air), storm-risk (deep convection possible here this hour; always pass it on), wet (light rain).',
  cloud_regime: 'Cu means cumulus, OD means overdevelopment and takes precedence. cu_hours and od_hours list their local times. cloud_capped and cloud_capped_hours independently flag cloud limiting thermal growth. Missing flags give no evidence of clear sky.',
  cloud_total_pct: 'Total cloud cover rounded to whole percent. cloud_low_pct, cloud_mid_pct and cloud_high_pct give cover by band. Bands can overlap. The low_cloud warning is separate.',
  cape_jkg: 'Convective available potential energy in J/kg.',
  bl_convergence_mps: 'Boundary-layer vertical motion from convergence in m/s, positive up and negative down. The daily max is the highest signed value. All max fields use available hours still ahead or in progress. Missing readings are unknown. Measured zeros are retained.',
  low_cloud: 'A low cloud deck over the model\'s ground; it may be valley stratus below a high launch, or cloud on the hill.',
  limit: 'The factor that capped the hour\'s stars: night; no-thermals; cloud-too-low (cloudbase too low to soar); climb (weak); height (low top of lift); strong-thermals (rough for students); wind-aloft; gusts; storms (deep convection); spreading-out (cumulus spreading into overcast); rain; low-cloud; hazard-data-missing; storm-nearby; storm; showers; wind-low.',
  missing_checks: 'gust, rain, cape, storm, reason, wind-profile: inputs that were missing; rating: the hour has no star rating; storm-neighbourhood: the search for storms and showers around the point was cut short at the model\'s edge; launch-gust: an outlook hour has no gust check.',
  wind_10m: 'Wind 10 m above the model\'s ground, from_deg where it blows from. gust_mps is the strongest gust over the gust_window_h hours up to the hour (0: at the hour), at least the mean wind.',
  wind_750m_above_model_ground: 'Wind 750 m above the model\'s ground.',
  lift_top_msl_m: 'The usable ceiling above sea level: the top of usable thermals or the cloudbase, whichever is lower (ceiling_is_cloudbase). At or below a launch\'s elevation, thermals do not reach that launch and the hour\'s stars and climb do not apply there. dry_top_msl_m is the dry thermal top when cloudbase caps it.',
  lift_top_above_model_ground_m: 'The same ceiling above the model\'s ground, about runs[].model_ground_m (column: basis.model_ground_m), the nearest model cell\'s height. Above a real launch it is lift_top_msl_m minus the launch\'s elevation.',
  climb_mps: 'Peak climb in a thermal core after a glider\'s 1.2 m/s sink; average climbs are lower.',
  rain_mm_h: 'Mean precipitation rate, snow included, over the rain_window_h hours up to the hour (0: at the hour).',
  no_lift: 'No usable thermals this hour (present only when true).',
  sheared: 'Thermals are weak for the wind shear in the lifting layer and get torn up (present only when true).',
  runs: 'Each run\'s model, grid, cycle_utc and age_hours (for a nested regional model, of the global run feeding it), late (older than the model usually is, counted from its own cycle), next_run_cycle_utc (the next run appears hours later, a day later for nested regional runs) and model_ground_m.',
  kinds: 'map: hourly map day. not_covered: the asked model\'s domain does not hold the place. outlook: past every hourly map, 3-hourly global-model points with no launch gust check. dropped: too few daytime hours to rate. past: before today at the place. out_of_horizon: past the run\'s last hour. column: outside_run (time not in the run), no_hours_in_run.',
  find: 'Each day\'s groups rank the named launches of one run; a second group, on the coarser global model, holds launches the regional run does not reach or could not give: never compare ranks across groups. newer_run_available: the newest run has no launch file yet, so an earlier one was read. launches_without_direction are not ranked: closed sites are among them. launches_unread could not be read: say so. reason no_launch_with_known_direction: none can be checked against the wind; use point and ask which way the launch faces. also_within_3_km: up to five other launches there with a window, and where their wind should blow from. Without altitude_msl_m the launch\'s height is unknown: lift and cloudbase were not checked against it.',
  window: 'Consecutive daylight hours with checked clear, wind that suits the launch and, for soaring, stars above 0 and lift reaching above launch; for mellow, no caution, storm-risk or rain, cloudbase not below launch, wind under 15 km/h, gusts under 20, climb under 1.2 m/s, and with launch_wind_uncertain the 750 m wind under 15 too. from and to are its first and last hour, in the asked place\'s time zone like every time here (own_time_zone: the launch\'s, when it differs); sunset is the launch\'s. hour_before and hour_after say what ends it (hourly-forecast-ends: the data stops, not the flying); without them the daylight, the run\'s start or the present hour does. The best two are listed; launches_with_window counts launches (on an early_look day, those with a usable three-hourly point). stars is the window\'s best; best_hour is the hour with most stars, then climb (mellow: least gusts), and launch_fit and from_deg are that hour\'s; hours under 1500 m of visibility count for none of these when the window has clearer ones; max_ and min_ values are the whole window\'s. cross_hours: wind from the side of the launch. gusty_hours: gusts of 30 km/h or more. min_cloudbase_above_launch_m: the lowest cumulus base; the real one can be a few hundred metres lower. min_visibility_m: shown under 5 km.',
  rank: 'The two best hours\' stars (mellow: up to 4 hours that are not foggy, and light wind), half a star less for each of: a wind from the side, gusts from 30 km/h or an estimated facing at the best hour or for half the window, uncertain launch wind, a caution, an advisory, low cloud, low visibility, a hazard right before or after, under 300 m of lift (mellow: of cloudbase) above launch.',
  launch_hours: 'hazard_hours, caution_hours, advisory_hours, low_cloud_hours and low_visibility_hours (under 5 km; visibility_unread: the model gave none) cover the launch\'s remaining daylight, window or not; unchecked_hours could not be checked. partial_day: the run covers only part of the daylight hourly; hours after hourly_until were not checked, so empty lists do not clear them: say so. Where the run has three-hourly points there, they open no window but their hazards are listed.',
  resolve: 'altitude_msl_m: the launch\'s height from the site catalogue; left out when unknown: ask the pilot. distance_km: from the asked point. launches_in_radius: how many launches are within radius_km; candidates shows the 8 nearest (truncated: more exist). nearest_launch: the nearest launch with a known facing when none is within radius_km, left out when none is in the 3 nearest site tiles; it can be far away: give its distance. The same hill can be listed twice from two catalogues with different facings: say so.',
  launch_fit: 'The wind against the launch\'s facing, as the app\'s map marks it: on; cross (from the side); gusty (straight on, gusts from 30 km/h); estimated (straight on, if the facing guessed from terrain is right); calm (under 6 km/h); any-direction. wind_directions lists where the wind may blow from: good and possible sectors; estimated_from_terrain: guessed from the slope, not surveyed; not_available: the catalogue gives none (closed, or no data); not_read: its tile could not be read in time. Without good sectors, ask the pilot which way the launch faces.',
  kept_out: 'Launches without a window, by what ruled out most of their midday hours: a hazard, the app\'s launch limits (wind-over-launch-limit from 28 km/h, gusts-over-launch-limit from 36, wind-aloft-over-launch-limit from 35 at 750 m, wind-aloft-from-behind from 20 over the crest), tailwind, light-tailwind (a light breeze from behind, not strong wind), unchecked, lift (no-soarable-lift, lift-below-launch), cloudbase-below-launch (cumulus base at or under launch: likely in cloud), for mellow a caution, storm-risk, wet or above-mellow-limits (wind, gust or climb), or no-daylight-left. launches_with_hazard_hours counts launches with any hour of each hazard or of storm-risk, window or not. closest_hour: the least bad hour when no launch has a window; it is not a window.',
  launch_wind_uncertain: 'The model\'s ground is over 300 m from the launch\'s height, or a height is unknown, so wind_10m may not be the launch\'s wind: read column with launch_msl_m.',
  early_look: 'A find day past the hourly map: its best three-hourly point, in whole stars. missing_checks names what was not checked there: always launch-gust, and climb or lift-top where unread.',
  not_ready: 'No run has a launch file for the day yet: try later, or use point.',
  unread: 'The day\'s launches could not be read: try again, or use point.',
  column: 'Rows by wind_fields per wind_heights_agl_m (above the model\'s ground; null above the top or across a gap; from the 10 m wind below lowest_level_agl_m). inversions by inversion_fields: at most the 2 lowest and the lowest strong, 0 none; rises of 0.3 °C or more between levels; strong: 1 °C at 0.2 °C/100 m. On pressure levels (basis.vertical) they are coarse and flicker: read the trend. Layers thinner than level_spacing_m are unseen. inversion_breaks: up to 2 layers strong 2 valid hours running and topping 200 m or more above ground, by break_fields; 0: none held; first_hour_gone null: still there. Free-air wind and temp_c: no slope flow, lee or 2 m cold; no gusts aloft, tow verdict, icing. no_thermals: no dry reach. A lowest freezing crossing can jump in near-0 °C air. shear_mps absent: a height unread. not_in_run: hours the run lacks.',
  not_assessed: 'Never part of any check. launch-fit: the wind against the launch\'s facing (find checks it). sheared-climb: whether wind shear tears the climb up (point shows sheared). ridge-lift: soaring in wind blowing up the slope. model-agreement and run-change: other models and earlier runs. true-terrain: real launch and ridge heights (the model\'s ground is smoothed). foehn, lee, wave, valley-wind: local terrain-driven flows. wind-shear-aloft: shear above the lifting layer is part of no check; column gives the number. airspace: airspace limits.',
  partial: 'The run covers fewer daylight hours of the day than usual, so its stars cover part of it.'
};

/** Single words the answers use as verdicts or values, and the entry that explains them. */
const VERDICTS: Record<string, keyof typeof GLOSSARY> = {
  on: 'launch_fit', cross: 'launch_fit', gusty: 'launch_fit', estimated: 'launch_fit', calm: 'launch_fit', any_direction: 'launch_fit',
  clear: 'checked', warning: 'checked', unknown: 'checked', hazard: 'hazards', storm: 'hazards', showers: 'hazards', rain: 'hazards', gusts: 'hazards',
  unstable: 'advisories', wet: 'advisories', tailwind: 'kept_out', cu: 'cloud_regime', od: 'cloud_regime', cloudbase: 'lift_top_msl_m', ceiling: 'lift_top_msl_m',
  outlook: 'kinds', map: 'kinds', dropped: 'kinds', night: 'limit', climb: 'climb_mps', height: 'limit'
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
/** Entries whose text has `name` as a whole word (a value such as lee or unchecked), for names of 3 letters or more. */
const mentions = (name: string) => name.length < 3 || !/^[a-z0-9_]+$/.test(name) ? []
  : (Object.keys(GLOSSARY) as (keyof typeof GLOSSARY)[]).filter(key => new RegExp(`(?<![\\w-])${name.replaceAll('_', '[_ -]')}(?![\\w-])`, 'i').test(GLOSSARY[key]));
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
