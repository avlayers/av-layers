import {
  ApiClient, checkedHour, classifyForecastDays, dayStars, daytime, expectedDaylight, lateRun, localMs, nextDay, pointCardValues, pointHourStars,
  resolveAutoBuild, runCycle, siteDay, wholeStars, zoneClock, type PinnedBuild, type PointFrame
} from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { withinGeographicBounds } from '@av/contracts/geometry';
import { LAYERS, type LayerId } from '@av/contracts/layers';
import { PRODUCTS } from '@av/contracts/models';
import { renderedFrames, type CatalogModelEntry, type ModelId } from '@av/contracts/publication';
import { windFromComponents } from '@av/soaring';

/** What the app shows as its Lift field: Auto ranks models by these, so a tool picks the model the app would. */
const LIFT_LAYERS: readonly LayerId[] = ['usable-lift-agl', 'usable-lift-msl'];
/** Never assessed at a point. Launch fit, model agreement and run change arrive with later tools. */
const NOT_ASSESSED = ['launch-fit', 'model-agreement', 'run-change', 'true-terrain', 'foehn', 'lee', 'wave', 'wind-shear-aloft', 'valley-wind', 'airspace'] as const;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PRODUCT = new Map(PRODUCTS.map(product => [product.modelId, product]));

type Api = Pick<ApiClient, 'catalog' | 'latest' | 'run' | 'sample' | 'pointSeries' | 'profile'>;
interface Place { readonly lat: number; readonly lon: number }
interface Options { readonly appOrigin: string; readonly now: () => number; readonly signal: AbortSignal }

/** Which run an answer read, how old its data is, when the next one starts, and the model's ground height at the place. */
function basis(build: PinnedBuild, now: number, groundM: number | null = null) {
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

/** The app's link to `place` at `validTime` on `model`, pinned to `run` when given (`previewQuery` reads it back). */
function appUrl(origin: string, model: string, place: Place, validTime: string | null, run: string | null): string {
  const params = new URLSearchParams({ model, ref: 'agl', lat: place.lat.toFixed(4), lon: place.lon.toFixed(4), z: '10' });
  if (run) params.set('run', run);
  if (validTime) params.set('t', validTime);
  params.set('site', `${place.lat.toFixed(5)},${place.lon.toFixed(5)}`);
  return `${origin}/?${params}`;
}

const value = (frame: PointFrame, layer: LayerId): number | null => {
  const cell = frame.layers[layer];
  return cell?.status === 'valid' && typeof cell.value === 'number' && Number.isFinite(cell.value) ? cell.value : null;
};
const round = (n: number | null | undefined, digits = 0): number | null => n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** digits) / 10 ** digits;
const degrees = (deg: number | null | undefined): number | null => deg == null ? null : Math.round(deg) % 360;

/**
 * One hour as the point card reads it (`pointCardValues`, without the map's 750 m override), plus the app's hour verdict.
 * An outlook hour skips the launch gust check, so it reads clear only as unknown.
 */
function hourOf(frame: PointFrame, build: PinnedBuild, timeZone: string, mapFrame: boolean) {
  const card = pointCardValues(frame, build), stars = card.stars;
  const clock = zoneClock(Date.parse(frame.validTime), timeZone);
  const verdict = stars ? checkedHour(stars) : 'unknown' as const;
  const storm = stars?.hazards.find(hazard => hazard.id === 'storm');
  return {
    local_time: clock ? `${String(Math.floor(clock.minute / 60)).padStart(2, '0')}:${String(clock.minute % 60).padStart(2, '0')}` : null,
    valid_utc: frame.validTime,
    ...(mapFrame ? {} : { outlook: true }),
    checked: !mapFrame && verdict === 'clear' ? 'unknown' as const : verdict,
    stars: stars?.status === 'valid' ? stars.stars : null,
    limit: stars?.limit ?? null,
    hazards: stars?.hazards.map(hazard => hazard.id) ?? [],
    ...(storm && 'level' in storm && storm.level ? { storm_level: storm.level } : {}),
    advisories: stars?.advisories ?? [],
    ...(stars?.lowCloud ? { low_cloud: true } : {}),
    missing_checks: [...stars?.missing ?? [], ...mapFrame ? [] : ['launch-gust']],
    wind_10m: { from_deg: degrees(card.windFromDeg), mps: round(card.windMps, 1), gust_mps: round(card.gustMps, 1), gust_window_h: card.gustWindowH ?? null },
    wind_750m_above_model_ground: card.aloft ? { from_deg: degrees(card.aloft.fromDeg), mps: round(card.aloft.mps, 1) } : null,
    lift_top_msl_m: round(card.liftMslM),
    lift_top_above_model_ground_m: round(card.liftAglM),
    ceiling_is_cloudbase: card.cloudBase,
    ...(card.dryTopMslM !== undefined ? { dry_top_msl_m: round(card.dryTopMslM) } : {}),
    climb_mps: round(card.climbMps, 1),
    ...(card.noLift ? { no_lift: true } : {}),
    ...(card.sheared ? { sheared: true } : {}),
    rain_mm_h: round(value(frame, 'precip-rate'), 1),
    rain_window_h: card.precipWindowH ?? null,
    cloud_total_pct: round(value(frame, 'cloud-cover-total'))
  };
}
type Hour = ReturnType<typeof hourOf>;

/** A day in one line per fact, to compare places before reading hours. */
function summary(hours: readonly Hour[]) {
  const max = (pick: (hour: Hour) => number | null) => hours.reduce<number | null>((best, hour) => { const v = pick(hour); return v !== null && (best === null || v > best) ? v : best; }, null);
  const union = (pick: (hour: Hour) => readonly string[]) => [...new Set(hours.flatMap(pick))];
  const times = (keep: (hour: Hour) => boolean) => hours.filter(keep).map(hour => hour.local_time);
  return {
    clear_hours: times(hour => hour.checked === 'clear'),
    unchecked_hours: times(hour => hour.checked === 'unknown'),
    warning_hours: times(hour => hour.checked === 'warning'),
    low_cloud_hours: times(hour => hour.low_cloud === true),
    hazards: union(hour => hour.hazards),
    advisories: union(hour => hour.advisories),
    max_wind_10m_mps: max(hour => hour.wind_10m.mps),
    max_gust_mps: max(hour => hour.wind_10m.gust_mps),
    max_lift_top_msl_m: max(hour => hour.lift_top_msl_m),
    max_climb_mps: max(hour => hour.climb_mps)
  };
}

const today = (now: number, timeZone: string) => zoneClock(now, timeZone)?.day ?? new Date(now).toISOString().slice(0, 10);
const weekday = (day: string) => WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]!;

/** The build `model` names, at `run` when given. */
const pinnedBuild = (api: Api, model: string, run: string | undefined, signal: AbortSignal) =>
  run ? api.run(model as ModelId, run, { signal }) : api.latest(model as ModelId, { signal });

/**
 * Auto's pick for one local day, the way the app picks for a time: at 18:00, else 13:00 when no model reaches 18:00.
 * A regional run ending between 13:00 and 18:00 leaves that day to the global model. Reads are shared across days.
 */
function autoPicker(api: Api, place: Place, signal: AbortSignal, now: () => number) {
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
      if (pick && Date.parse(pick.build.manifest.frames.at(-1)?.validTime ?? '') >= at) return pick.build;
    }
    return null;
  };
}

interface PointRequest extends Place {
  /** Site-local first day, YYYY-MM-DD; today there when absent. */
  readonly date?: string;
  readonly days?: number;
  readonly detail?: 'hours' | 'day';
  readonly model?: string;
  readonly run?: string;
}

/** The `point` tool: each asked day at a place, from Auto's model for that day or the one asked for. */
export async function pointForecast(api: Api, request: PointRequest, options: Options) {
  const place = { lat: request.lat, lon: request.lon }, now = options.now();
  const zone = resolveSiteTimeZone(place.lat, place.lon), timeZone = zone.timeZone, localToday = today(now, timeZone);
  const first = request.date ?? localToday, count = Math.min(7, Math.max(1, request.days ?? 3));
  const dates: string[] = [first];
  while (dates.length < count) dates.push(nextDay(dates.at(-1)!));

  const future = dates.at(-1)! >= localToday;
  const fixed = future && request.model && request.model !== 'auto' ? await pinnedBuild(api, request.model, request.run, options.signal) : null;
  const pick = fixed ? null : autoPicker(api, place, options.signal, options.now);
  const builds = new Map<string, PinnedBuild>(), byDate = new Map<string, PinnedBuild | null>();
  for (const date of dates) {
    const build = date < localToday ? null : fixed ?? await pick!(date, timeZone);
    if (build) builds.set(build.manifest.buildId, build);
    byDate.set(date, build);
  }
  const series = new Map<string, readonly PointFrame[]>();
  for (const [id, build] of builds) {
    const loader = api.pointSeries(build, place, { terrain: false });
    try { series.set(id, (await loader.load('forecast', options.signal)).frames); } finally { loader.dispose(); }
  }
  const runs = Object.fromEntries([...builds].map(([id, build]) => [id,
    basis(build, now, series.get(id)?.find(frame => frame.profile?.modelTerrainM != null)?.profile?.modelTerrainM ?? null)]));

  const days = dates.map(date => {
    const head = { date, weekday: weekday(date) }, build = byDate.get(date) ?? null;
    if (date < localToday) return { ...head, kind: 'past' as const };
    if (!build) return { ...head, kind: 'out_of_horizon' as const };
    const frames = series.get(build.manifest.buildId) ?? [];
    const mapIds = new Set(renderedFrames(build.manifest).map(frame => frame.id));
    const classified = classifyForecastDays(frames, index => mapIds.has(frames[index]!.id), timeZone).find(day => day.day === date);
    const base = { ...head, run: build.manifest.buildId };
    if (!classified) return { ...base, kind: 'out_of_horizon' as const };
    if (classified.kind === 'dropped') return { ...base, kind: 'dropped' as const };
    const indices = [...classified.map, ...classified.tail].sort((a, b) => a - b);
    const figure = dayStars(indices.map(index => ({ validMs: Date.parse(frames[index]!.validTime), stars: pointHourStars(frames[index]!) })), timeZone);
    // Night hours decide nothing and would triple the answer: listed are daylight and the 06:00-21:00 the day's stars cover.
    const light = siteDay(date, timeZone, place);
    const listed = indices.filter(index => { const ms = Date.parse(frames[index]!.validTime); return light.daylight(ms) || daytime(ms, timeZone); });
    const hours = listed.map(index => hourOf(frames[index]!, build, timeZone, mapIds.has(frames[index]!.id)));
    const linkHour = frames[listed.find(index => (zoneClock(Date.parse(frames[index]!.validTime), timeZone)?.minute ?? 0) >= 13 * 60) ?? listed[0] ?? indices[0]!]!;
    return {
      ...base,
      kind: classified.kind,
      stars: classified.kind === 'outlook' && typeof figure === 'number' ? wholeStars(figure) : figure,
      partial: indices.filter(index => light.daylight(Date.parse(frames[index]!.validTime))).length < expectedDaylight(light, build),
      summary: summary(hours),
      ...(request.detail === 'day' ? {} : { hours }),
      app_url: appUrl(options.appOrigin, build.manifest.model, place, linkHour.validTime, build.manifest.buildId)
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

interface ColumnRequest extends Place { readonly time: string; readonly model?: string; readonly run?: string }

/** `time` as an instant: with an offset as written, without one as wall time at the place. */
function instant(time: string, timeZone: string): number {
  if (/(Z|[+-]\d{2}:\d{2})$/.test(time)) return Date.parse(time);
  const [day, clock] = time.split('T') as [string, string];
  const [hour, minute] = clock.split(':').map(Number) as [number, number];
  return localMs(day, hour * 60 + minute, timeZone);
}

/** The `column` tool: the hour's sounding at a place as data (`/profile`). */
export async function columnForecast(api: Api, request: ColumnRequest, options: Options) {
  const place = { lat: request.lat, lon: request.lon }, now = options.now();
  const { timeZone } = resolveSiteTimeZone(place.lat, place.lon), validMs = instant(request.time, timeZone);
  const head = { now_utc: new Date(now).toISOString(), place: { lat: place.lat, lon: place.lon, time_zone: timeZone } };
  const build = request.model && request.model !== 'auto'
    ? await pinnedBuild(api, request.model, request.run, options.signal)
    : (await resolveAutoBuild(api, { ...place, validTimeMs: validMs, now: options.now, layers: LIFT_LAYERS, signal: options.signal }))?.build ?? null;
  if (!build) return { ...head, available: false as const, reason: 'no model covers this place at that time' };
  const frame = [...build.manifest.frames].reverse().find(candidate => Date.parse(candidate.validTime) <= validMs) ?? null;
  if (!frame || validMs - Date.parse(frame.validTime) > 3 * 3_600_000) {
    return { ...head, available: false as const, reason: 'that time is outside this run', basis: basis(build, now) };
  }
  const response = await api.profile(build, { ...place, frames: [frame.id], signal: options.signal });
  const hour = response.frames[0]!, profile = hour.profile;
  return {
    ...head,
    available: true as const,
    run: build.manifest.buildId,
    basis: basis(build, now, profile.modelTerrainM),
    valid_utc: hour.validTime,
    profile_status: profile.status,
    levels: profile.levels.map(level => {
      const wind = windFromComponents(level.uWindMps, level.vWindMps);
      return { pressure_hpa: round(level.pressureHpa, 1), height_msl_m: round(level.heightM), temp_c: round(level.temperatureC, 1),
        dew_point_c: round(level.dewPointC, 1), wind_from_deg: degrees(wind.directionDeg), wind_mps: round(wind.speedMps, 1) };
    }),
    app_url: appUrl(options.appOrigin, build.manifest.model, place, hour.validTime, build.manifest.buildId)
  };
}

/** What every field and verdict of the answers means; the instructions point here. */
const GLOSSARY = {
  stars: '0-5 in half stars: how good the hour is for thermal soaring (climb, top of lift, wind, cloud). Ridge soaring and calm student air need the wind, gust and climb figures instead.',
  day_stars: 'The best hour from 06:00 to 21:00 local, or "hazard" when any of those hours is a hazard hour: read the hours for the flyable window around it. An outlook day\'s stars are rounded to whole stars.',
  checked: 'clear: every check the star rating makes was made and none fired; the not_assessed items are outside it. warning: a hazard fired. unknown: a check could not be made (missing_checks), or the hour is an outlook hour.',
  summary: 'clear_hours: hours with every check made and none fired, 0-star calm hours too; unchecked_hours: hours that read unknown; warning_hours: hours with a hazard; low_cloud_hours: hours under a low cloud deck; then the day\'s hazards, advisories, and strongest or highest values over its listed hours.',
  hazards: 'storm (storm_level 1 dry lightning, 2 thunderstorm, 3 thunderstorm with lightning), storm-nearby (a storm or showers within 15 km), storm-ring (a storm or showers within the 30 km ring), showers, rain, gusts, wind-low (strong wind in the lowest 500 m), wind-aloft (strong wind above it). Any one makes the hour a warning.',
  advisories: 'unstable (lively air), storm-risk (deep convection possible here this hour; always pass it on), wet (light rain).',
  low_cloud: 'A low cloud deck over the model\'s ground; it may be valley stratus below a high launch, or cloud on the hill.',
  limit: 'The factor that capped the hour\'s stars.',
  missing_checks: 'gust, rain, cape, storm, reason, wind-profile: inputs that were missing; launch-gust: an outlook hour has no gust check.',
  wind_10m: 'Wind 10 m above the model\'s ground, from_deg where it blows from. gust_mps is the strongest gust over the gust_window_h hours up to the hour (0: at the hour), at least the mean wind.',
  wind_750m_above_model_ground: 'Wind 750 m above the model\'s ground.',
  lift_top_msl_m: 'The usable ceiling above sea level: the top of usable thermals or the cloudbase, whichever is lower (ceiling_is_cloudbase). dry_top_msl_m is the dry thermal top when cloudbase caps it.',
  lift_top_above_model_ground_m: 'The same ceiling above the model\'s ground, about runs[].model_ground_m (column: basis.model_ground_m), the nearest model cell\'s height. Above a real launch it is lift_top_msl_m minus the launch\'s elevation.',
  climb_mps: 'Peak climb in a thermal core after a glider\'s 1.2 m/s sink; average climbs are lower.',
  rain_mm_h: 'Mean precipitation rate, snow included, over the rain_window_h hours up to the hour (0: at the hour).',
  no_lift: 'No usable thermals this hour (present only when true).',
  sheared: 'Thermals are weak for the wind shear in the lifting layer and get torn up (present only when true).',
  runs: 'Each run\'s model, grid, cycle_utc and age_hours (for a nested regional model, of the global run feeding it), late (older than the model usually is, counted from its own cycle), next_run_cycle_utc (the next run appears hours later, a day later for nested regional runs) and model_ground_m.',
  kinds: 'map: hourly map day. outlook: past every hourly map, 3-hourly global-model points with stars and storm checks only. dropped: too few daytime hours to rate. past: before today at the place. out_of_horizon: past the run\'s last hour.',
  partial: 'The run covers fewer daylight hours of the day than usual, so its stars cover part of it.'
};

/** The `catalog` tool: the models, which cover a place and which Auto picks there now, and what each field and verdict means. */
export async function catalogAnswer(api: Api, place: Place | null, options: Pick<Options, 'now' | 'signal'>) {
  const now = options.now(), rows = await api.catalog({ signal: options.signal });
  const auto = place ? await resolveAutoBuild(api, { ...place, validTimeMs: now, now: options.now, layers: LIFT_LAYERS, signal: options.signal }) : null;
  return {
    now_utc: new Date(now).toISOString(),
    models: PRODUCTS.map(product => {
      const row = rows.find(entry => entry.model === product.modelId), frameHours = product.frameHours;
      return {
        model: product.modelId, label: product.label, attribution: product.attribution, forced_by: product.forcingModel ?? null,
        grid_km: Math.round(product.nominalDxMeters / 100) / 10, cycles_utc: product.forecast.cycleHoursUtc,
        hourly_map_hours: product.mapEndHour ?? frameHours.at(-1) ?? null, horizon_hours: frameHours.at(-1) ?? null,
        covers_place: place ? withinGeographicBounds(place.lat, place.lon, product.bounds) : null,
        available: row?.available ?? false, latest_cycle_utc: row?.cycle ?? null
      };
    }),
    auto_pick_now: auto ? auto.build.manifest.model : null,
    fields: Object.values(LAYERS).map(layer => ({ id: layer.id, label: layer.label, units: layer.units, height_reference: layer.verticalReference })),
    glossary: GLOSSARY
  };
}
