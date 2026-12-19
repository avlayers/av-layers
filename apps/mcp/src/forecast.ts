import {
  ApiClient, checkedHour, classifyForecastDays, dayStars, daytime, expectedDaylight, lateRun, localMs, nextDay, pointCardValues, pointHourStars,
  resolveAutoBuild, siteDay, wholeStars, zoneClock, type PinnedBuild, type PointFrame
} from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { LAYERS, type LayerId } from '@av/contracts/layers';
import { PRODUCTS } from '@av/contracts/models';
import { renderedFrames, type CatalogModelEntry, type ModelId } from '@av/contracts/publication';

/** What the app shows as its Lift field: Auto ranks models by these, so a tool picks the model the app would. */
const LIFT_LAYERS: readonly LayerId[] = ['usable-lift-agl', 'usable-lift-msl'];
/** Never assessed at a point. Launch fit, model agreement and run change arrive with later tools. */
const NOT_ASSESSED = ['foehn', 'wind-shear-aloft', 'lee', 'launch-fit', 'model-agreement', 'run-change', 'true-terrain'] as const;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PRODUCT = new Map(PRODUCTS.map(product => [product.modelId, product]));

type Api = Pick<ApiClient, 'catalog' | 'latest' | 'run' | 'sample' | 'pointSeries' | 'profile'>;

interface Place { readonly lat: number; readonly lon: number }

/** Which run an answer read, how old it is and when the next one is due. */
function basis(build: PinnedBuild, now: number) {
  const { manifest } = build, product = PRODUCT.get(manifest.model);
  const cycleMs = Date.parse(manifest.cycle), hours = product?.forecast.cycleHoursUtc ?? [];
  let next: number | null = null;
  for (let day = 0; day < 3 && next === null; day++) {
    const midnight = Date.UTC(new Date(cycleMs).getUTCFullYear(), new Date(cycleMs).getUTCMonth(), new Date(cycleMs).getUTCDate() + day);
    next = hours.map(hour => midnight + hour * 3_600_000).find(ms => ms > cycleMs) ?? null;
  }
  return {
    model: manifest.model,
    model_label: product?.label ?? manifest.model,
    /** A nested model's boundary model: it is the same family for agreement. */
    forced_by: product?.forcingModel ?? null,
    grid_km: product ? Math.round(product.nominalDxMeters / 100) / 10 : null,
    run: manifest.buildId,
    cycle_utc: manifest.cycle,
    age_hours: Math.round((now - cycleMs) / 360_000) / 10,
    late: lateRun(manifest.model, manifest.cycle, now),
    /** The next run's cycle time: its forecast appears hours later. */
    next_run_cycle_utc: next === null ? null : new Date(next).toISOString(),
    star_method: manifest.descriptors.layers['star-rating']?.methodId ?? null,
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

/** One hour as the point card reads it (`pointCardValues`, without the map's 750 m override), plus the app's hour verdict. */
function hourOf(frame: PointFrame, build: PinnedBuild, timeZone: string, mapFrame: boolean) {
  const card = pointCardValues(frame, build), stars = card.stars;
  const clock = zoneClock(Date.parse(frame.validTime), timeZone);
  return {
    local_time: clock ? `${String(Math.floor(clock.minute / 60)).padStart(2, '0')}:${String(clock.minute % 60).padStart(2, '0')}` : null,
    valid_utc: frame.validTime,
    step: mapFrame ? 'hourly-map' as const : 'outlook' as const,
    checked: stars ? checkedHour(stars) : 'unknown' as const,
    stars: stars?.status === 'valid' ? stars.stars : null,
    limit: stars?.limit ?? null,
    hazards: stars?.hazards.map(hazard => hazard.id) ?? [],
    advisories: stars?.advisories ?? [],
    missing_checks: stars?.missing ?? [],
    ...(mapFrame ? {} : { not_assessed: ['launch-gust', 'hourly-steps'] }),
    wind: { from_deg: round(card.windFromDeg), mps: round(card.windMps, 1), gust_mps: round(card.gustMps, 1), gust_window_h: card.gustWindowH ?? null },
    wind_750m_above_model_ground: card.aloft ? { from_deg: round(card.aloft.fromDeg), mps: round(card.aloft.mps, 1) } : null,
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

const today = (now: number, timeZone: string) => zoneClock(now, timeZone)?.day ?? new Date(now).toISOString().slice(0, 10);
const weekday = (day: string) => WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]!;

/** Auto's pick for one local day, the way the app picks for a time: catalog and `latest` read once per call. */
function autoPicker(api: Api, place: Place, signal: AbortSignal, now: () => number) {
  let catalog: Promise<CatalogModelEntry[]> | null = null;
  const latest = new Map<string, Promise<PinnedBuild>>();
  const cached: Pick<ApiClient, 'catalog' | 'latest' | 'sample'> = {
    catalog: options => catalog ??= api.catalog(options),
    latest: (model, options) => {
      let pending = latest.get(model);
      if (!pending) latest.set(model, pending = api.latest(model, options));
      return pending;
    },
    sample: (build, request) => api.sample(build, request)
  };
  return async (day: string, timeZone: string): Promise<PinnedBuild | null> => {
    for (const minute of [18 * 60, 13 * 60]) {
      const pick = await resolveAutoBuild(cached, { ...place, validTimeMs: localMs(day, minute, timeZone), now, layers: LIFT_LAYERS, signal });
      if (pick && Date.parse(pick.build.manifest.frames.at(-1)!.validTime) >= localMs(day, minute, timeZone)) return pick.build;
    }
    return null;
  };
}

interface PointRequest {
  readonly lat: number;
  readonly lon: number;
  /** Site-local first day, YYYY-MM-DD; today there when absent. */
  readonly date?: string;
  readonly days?: number;
  readonly model?: string;
  readonly run?: string;
}

/** The `point` tool: each asked day at a place, hour by hour, from Auto's model for that day or the one asked for. */
export async function pointForecast(api: Api, request: PointRequest, options: { appOrigin: string; now: () => number; signal: AbortSignal }) {
  const place = { lat: request.lat, lon: request.lon }, now = options.now();
  const zone = resolveSiteTimeZone(place.lat, place.lon), timeZone = zone.timeZone;
  const first = request.date ?? today(now, timeZone), count = Math.min(7, Math.max(1, request.days ?? 3));
  const dates: string[] = [first];
  while (dates.length < count) dates.push(nextDay(dates.at(-1)!));

  const fixed = request.model && request.model !== 'auto'
    ? request.run ? await api.run(request.model as ModelId, request.run, { signal: options.signal }) : await api.latest(request.model as ModelId, { signal: options.signal })
    : null;
  const pick = fixed ? null : autoPicker(api, place, options.signal, options.now);
  const builds = new Map<string, PinnedBuild>(), byDate = new Map<string, PinnedBuild | null>();
  for (const date of dates) {
    const build = fixed ?? await pick!(date, timeZone);
    if (build) builds.set(build.manifest.buildId, build);
    byDate.set(date, build);
  }
  const series = new Map<string, readonly PointFrame[]>();
  for (const [id, build] of builds) {
    const loader = api.pointSeries(build, place, { terrain: false });
    try { series.set(id, (await loader.load('forecast', options.signal)).frames); } finally { loader.dispose(); }
  }

  const days = dates.map(date => {
    const build = byDate.get(date) ?? null;
    if (!build) return { date, weekday: weekday(date), kind: 'out_of_horizon' as const };
    const frames = series.get(build.manifest.buildId) ?? [];
    const mapIds = new Set(renderedFrames(build.manifest).map(frame => frame.id));
    const classified = classifyForecastDays(frames, index => mapIds.has(frames[index]!.id), timeZone).find(day => day.day === date);
    const base = { date, weekday: weekday(date), basis: basis(build, now) };
    if (!classified) return { ...base, kind: 'out_of_horizon' as const };
    if (classified.kind === 'dropped') return { ...base, kind: 'dropped' as const, note: 'too few daytime hours in this run to rate the day' };
    const indices = [...classified.map, ...classified.tail].sort((a, b) => a - b);
    const figure = dayStars(indices.map(index => ({ validMs: Date.parse(frames[index]!.validTime), stars: pointHourStars(frames[index]!) })), timeZone);
    // Night hours decide nothing and would triple the answer: listed are daylight and the 06:00-21:00 the day's stars cover.
    const light = siteDay(date, timeZone, place);
    const daylight = indices.filter(index => { const ms = Date.parse(frames[index]!.validTime); return light.daylight(ms) || daytime(ms, timeZone); });
    const hours = daylight.map(index => hourOf(frames[index]!, build, timeZone, mapIds.has(frames[index]!.id)));
    const linkHour = frames[daylight.find(index => (zoneClock(Date.parse(frames[index]!.validTime), timeZone)?.minute ?? 0) >= 13 * 60) ?? daylight[0] ?? indices[0]!]!;
    return {
      ...base,
      kind: classified.kind,
      stars: figure,
      ...(classified.kind === 'outlook' && typeof figure === 'number' ? { stars_shown_as: wholeStars(figure) } : {}),
      partial: indices.filter(index => light.daylight(Date.parse(frames[index]!.validTime))).length < expectedDaylight(light, build),
      hours,
      app_url: appUrl(options.appOrigin, build.manifest.model, place, linkHour.validTime, build.manifest.buildId),
      latest_url: appUrl(options.appOrigin, build.manifest.model, place, linkHour.validTime, null)
    };
  });

  return {
    now_utc: new Date(now).toISOString(),
    place: { lat: place.lat, lon: place.lon, time_zone: timeZone, time_zone_is_utc_fallback: zone.isUtcFallback, today: today(now, timeZone) },
    not_assessed: NOT_ASSESSED,
    days
  };
}

interface ColumnRequest { readonly lat: number; readonly lon: number; readonly time: string; readonly model?: string; readonly run?: string }

/** The `column` tool: the hour's sounding at a place as data (`/profile`). */
export async function columnForecast(api: Api, request: ColumnRequest, options: { appOrigin: string; now: () => number; signal: AbortSignal }) {
  const place = { lat: request.lat, lon: request.lon }, now = options.now(), validMs = Date.parse(request.time);
  if (!Number.isFinite(validMs)) throw new Error('time must be an ISO 8601 date-time');
  const { timeZone } = resolveSiteTimeZone(place.lat, place.lon);
  const build = request.model && request.model !== 'auto'
    ? request.run ? await api.run(request.model as ModelId, request.run, { signal: options.signal }) : await api.latest(request.model as ModelId, { signal: options.signal })
    : (await resolveAutoBuild(api, { ...place, validTimeMs: validMs, now: options.now, layers: LIFT_LAYERS, signal: options.signal }))?.build ?? null;
  if (!build) return { now_utc: new Date(now).toISOString(), available: false as const, reason: 'no model covers this place at that time' };
  const frame = [...build.manifest.frames].reverse().find(candidate => Date.parse(candidate.validTime) <= validMs) ?? null;
  if (!frame || validMs - Date.parse(frame.validTime) > 3 * 3_600_000) {
    return { now_utc: new Date(now).toISOString(), available: false as const, reason: 'that time is outside this run', basis: basis(build, now) };
  }
  const response = await api.profile(build, { ...place, frames: [frame.id], signal: options.signal });
  const hour = response.frames[0]!, card = pointCardValues(hour, build), profile = hour.profile;
  return {
    now_utc: new Date(now).toISOString(),
    available: true as const,
    basis: basis(build, now),
    place: { lat: place.lat, lon: place.lon, time_zone: timeZone },
    valid_utc: hour.validTime,
    model_ground_m: round(profile.modelTerrainM),
    profile_status: profile.status,
    lift_top_msl_m: round(card.liftMslM),
    ceiling_is_cloudbase: card.cloudBase,
    climb_mps: round(card.climbMps, 1),
    levels: profile.levels.map(level => {
      const speed = level.uWindMps === null || level.vWindMps === null ? null : Math.hypot(level.uWindMps, level.vWindMps);
      const from = speed === null || speed === 0 ? null : (Math.atan2(-level.uWindMps!, -level.vWindMps!) * 180 / Math.PI + 360) % 360;
      return { pressure_hpa: round(level.pressureHpa, 1), height_msl_m: round(level.heightM), temp_c: round(level.temperatureC, 1),
        dew_point_c: round(level.dewPointC, 1), wind_from_deg: round(from), wind_mps: round(speed, 1) };
    }),
    app_url: appUrl(options.appOrigin, build.manifest.model, place, hour.validTime, build.manifest.buildId)
  };
}

/** The `catalog` tool: the models, which cover a place and which Auto picks there now, and what each field and verdict means. */
export async function catalogAnswer(api: Api, place: Place | null, options: { now: () => number; signal: AbortSignal }) {
  const now = options.now(), rows = await api.catalog({ signal: options.signal });
  const auto = place ? await resolveAutoBuild(api, { ...place, validTimeMs: now, now: options.now, layers: LIFT_LAYERS, signal: options.signal }) : null;
  return {
    now_utc: new Date(now).toISOString(),
    models: PRODUCTS.map(product => {
      const row = rows.find(entry => entry.model === product.modelId);
      const [west, south, east, north] = product.bounds;
      const covers = place ? place.lat >= south && place.lat <= north && (west <= east ? place.lon >= west && place.lon <= east : place.lon >= west || place.lon <= east) : null;
      const frameHours = product.frameHours;
      return {
        model: product.modelId, label: product.label, attribution: product.attribution, forced_by: product.forcingModel ?? null,
        grid_km: Math.round(product.nominalDxMeters / 100) / 10, cycles_utc: product.forecast.cycleHoursUtc,
        hourly_map_hours: product.mapEndHour ?? frameHours.at(-1) ?? null, horizon_hours: frameHours.at(-1) ?? null,
        covers_place: covers, available: row?.available ?? false, latest_cycle_utc: row?.cycle ?? null
      };
    }),
    auto_pick_now: auto ? auto.build.manifest.model : null,
    fields: Object.values(LAYERS).map(layer => ({ id: layer.id, label: layer.label, units: layer.units, height_reference: layer.verticalReference })),
    verdicts: {
      stars: '0-5 in half stars: how good the hour is for thermal soaring (climb, top of lift, wind, cloud). Not a rating for ridge soaring or for calm student air.',
      checked: 'clear: every weather check was made and none fired. warning: a hazard fired. unknown: at least one check could not be made, so never read it as clear.',
      hazards: 'Ids of the checks that fired in the hour; any one makes it a warning hour.',
      advisories: 'Cautions short of a hazard: unstable (lively air), storm-risk (storms possible nearby or later), wet. Always pass storm-risk on.',
      limit: 'The factor that capped the hour\'s stars.',
      missing_checks: 'Checks that could not be made this hour; why an hour reads unknown.',
      no_lift: 'No usable thermals this hour.',
      sheared: 'Thermals are weak for the wind shear in the lifting layer and get torn up. Shear above the top of lift is not checked.',
      outlook: 'Days past every hourly map are GFS 3-hourly point frames: rated with stars and storm, without the launch gust or hourly steps.'
    }
  };
}
