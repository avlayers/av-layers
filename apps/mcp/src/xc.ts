import { DAY_MS } from '@av/contracts/time';
import { ApiError, InvalidApiResponseError } from '@av/client';
import { unpackSuggestedRoute } from '@av/client/route/suggestion';
import { fetchRouteEstimate } from '@av/client/xc';
import { normalizeLon } from '@av/contracts/geometry';
import { DEFAULT_XC_POLAR, type XcPolarId, type XcShapeMode } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import { solarDayIndex, solarDayWindow } from '@av/contracts/xc-day';
import { solverTrimKmh, XC_POLAR_SPEEDS_KMH } from '@av/contracts/xc-file';
import type { XcQueryMode } from '@av/contracts/xc-route';
import { launchAt, launchByDeadline, launchName } from './launches.ts';
import { ATTRIBUTION } from './site-catalogue.ts';
import { localDateTime, localTime, utcMinute } from './hours.ts';
import { iso, mapLink, plan, type Selection } from './plan.ts';
import { readReach } from './reach.ts';
import { readCorridor } from './route.ts';
import type { Options, Place } from './runs.ts';
import { clearanceWarning, taskLink, type Pace } from './task-link.ts';
import type { LaunchClient } from './upstream.ts';

interface Launch extends Place, Selection { wing?: XcPolarId }
const unchecked = ['launch', 'terrain', 'glide', 'landing', 'airspace'];

export async function reach(api: LaunchClient, args: Launch & Pace & { shape?: XcShapeMode; headings?: 'map_best' | 'downwind' }, options: Options) {
  const { lat, lon, wing = DEFAULT_XC_POLAR, shape = 'open', speed_kmh, speed_basis, headings = 'map_best' } = args;
  const origin = { lat, lon }, window = args.start ? 'hour' : 'day';
  const selected = await plan(api, origin, args, options);
  if (selected.failure) return { ...selected.failure, not_assessed: unchecked };
  const { head, timeZone, frame, build, ms } = selected;
  const map = await readReach(api, build, { lat, lon, wing, shape, window, timeZone, frame: frame.id }, options);
  const url = mapLink(options, build, origin, frame.validTime, args.units);
  for (const [key, value] of Object.entries({ xc: '1', xcShape: shape, xcWin: window, xcWing: wing })) url.searchParams.set(key, value);
  const bearing = headings === 'downwind' ? headings : map.bearing_deg;
  const line = speed_kmh && speed_basis ? {
    speed_kmh, speed_basis, direction: headings,
    ...bearing === undefined ? { available: false, reason: 'no-open-bearing' }
      : await readCorridor(api, build, { origin, startMs: ms, speedKmh: speed_kmh, speedBasis: speed_basis, bearing, timeZone }, options)
  } : undefined;
  return { ...head, kind: 'reach', wing, shape, window, map, line, app_url: url.href, not_assessed: unchecked };
}

export async function suggest(api: LaunchClient, args: Launch & { mode?: XcQueryMode; include_controlled?: boolean; solver_speed_kmh?: number; launch_altitude_msl_m?: number }, options: Options) {
  const { lat, lon, mode = 'auto', solver_speed_kmh: speed, launch_altitude_msl_m: given } = args;
  const origin = { lat, lon }, polar = speed ? undefined : args.wing ?? DEFAULT_XC_POLAR;
  const selected = await plan(api, origin, args, options);
  if (selected.failure) return { ...selected.failure, not_assessed: unchecked };
  const { head, build, timeZone, ms, date } = selected;
  const roundedLon = Number(Number(lon.toFixed(5)).toFixed(4));
  const canonicalLon = roundedLon === 180 ? -180 : roundedLon;
  const day = solarDayWindow(canonicalLon, args.start ? ms : Date.parse(date + 'T12:00Z') - canonicalLon * 240000);
  const earliest = Math.max(options.now(), args.start ? ms : day.startMs);
  const solar_date = iso(day.index * DAY_MS).slice(0, 10);
  const context = { ...head, mode, solar_date, earliest_utc: iso(earliest), not_assessed: unchecked };
  if (earliest >= day.endMs) return { ...context, kind: 'past' };
  const frames = renderedFrames(build.manifest);
  const first = frames.find(f => Date.parse(f.validTime) >= earliest);
  if (!first || Date.parse(first.validTime) >= day.endMs) return { ...context, kind: 'not_mapped' };
  const site = given === undefined ? await launchByDeadline(launchAt(options.appOrigin, origin, options.signal).catch(() => null)) : null;
  options.signal.throwIfAborted();
  const ground = given ?? site?.launch?.altitude;
  // A date asks the API for solar noon, which can fall outside a partial map day.
  const ref = earliest === day.startMs ? day.noonMs : earliest;
  const time = ref < Date.parse(frames[0]!.validTime) || ref > Date.parse(frames.at(-1)!.validTime)
    ? first.id : earliest === day.startMs ? solar_date : iso(earliest);
  let estimate;
  try {
    estimate = await fetchRouteEstimate({ ...api.xcOptions, retry: false }, build,
      { lat, lon, mode, polar, speed, ground, time, controlled: args.include_controlled ? 'include' : undefined, signal: options.signal });
  } catch (error) {
    if (error instanceof ApiError && ['outside-domain', 'product-unavailable', 'airspace-unavailable'].includes(error.code)) {
      return { ...context, kind: 'unavailable', reason: error.code };
    }
    throw error;
  }
  const mismatch = () => new InvalidApiResponseError('Route estimate differs from request');
  // #1738 accepts small coordinate differences in the returned route origin.
  const ORIGIN_TOLERANCE_DEG = 0.00006;
  const same = (p: Place) => Math.abs(p.lat - lat) < ORIGIN_TOLERANCE_DEG && Math.abs(normalizeLon(p.lon - lon)) < ORIGIN_TOLERANCE_DEG;
  const { routes, summary } = estimate;
  const routeControlled = estimate.controlled === 'include';
  if (!same(estimate.origin) || estimate.localSolarDate !== solar_date || (polar && polar !== estimate.polar)
    || estimate.trimSpeedKmh !== (polar ? XC_POLAR_SPEEDS_KMH[polar] : Math.round(solverTrimKmh(speed!) * 10) / 10)
    || routes.length !== new Set(routes.map(r => r.mode)).size || (routes.length && (summary.unflyableReason || summary.unflyableDetail))) throw mismatch();
  const tasks = routes.map((r, i) => {
    const { points, taskSpeed, dwellS, startMs } = unpackSuggestedRoute(r, origin);
    const frame = frames.find(f => f.id === r.startFrame);
    const okShares = r.legShares.length === points.length - 1
      || (r.closed && (r.mode === 'fai' || r.mode === 'flat') && points.length === 5 && r.legShares.length === 3);
    const arrivalMs = Date.parse(r.arrivalTime);
    if (!frame || Date.parse(frame.validTime) !== startMs || startMs < earliest || solarDayIndex(canonicalLon, startMs) !== day.index
      || !(arrivalMs > startMs) || (mode !== 'auto' && r.mode !== mode)
      || !same(r.turnpoints[0]!) || r.closed !== (r.mode !== 'open') || (r.closed && !same(r.turnpoints.at(-1)!))
      || !okShares || r.legSpeedsKmh?.length !== points.length - 1) throw mismatch();
    const pace = { routeControlled, speed_kmh: taskSpeed, speed_basis: 'ground' as const, units: args.units };
    return {
      rank: i+1, mode: r.mode, distance_km: r.distanceKm, points: r.xcPoints, multiplier: r.xcMultiplier,
      turnpoints: points, leg_shares: r.legShares, leg_speeds_kmh: r.legSpeedsKmh, launch_dwell_s: dwellS,
      start_utc: utcMinute(startMs), start_local: localDateTime(startMs, timeZone),
      arrival_utc: utcMinute(arrivalMs), arrival_local: localDateTime(arrivalMs, timeZone), duration_min: r.durationMinutes,
      average_ground_kmh: r.averageSpeedKmh, mean_climb_mps: r.meanClimbMps, optimizer_margin_m: r.cruxClearanceM,
      robust_late_30m: r.robustLate30m, domain_clipped: r.domainClipped,
      ...routeControlled ? clearanceWarning : {},
      ...r.windAdvisory ? { wind_advisory: true } : {},
      ...r.dangerAirspace ? { danger_airspace: true } : {},
      app_url: taskLink(options, build, frame.validTime, points, pace, startMs, r.legSpeedsKmh, dwellS, estimate.polar)
    };
  });
  const raw = !tasks.length ? summary.unflyableDetail : undefined;
  const validMs = raw?.validTime ? Date.parse(raw.validTime) : NaN;
  const detail = raw ? {
    cause: raw.cause,
    ...raw.scope ? { scope: raw.scope } : {},
    ...raw.ceilingM !== undefined ? (raw.ceilingDatum === 'AGL' ? { ceiling_agl_m: raw.ceilingM } : { ceiling_msl_m: raw.ceilingM }) : {},
    ...raw.flightLevel !== undefined ? { flight_level: raw.flightLevel } : {},
    ...raw.windKmh !== undefined ? { wind_kmh: raw.windKmh } : {},
    ...raw.validTime ? { valid_utc: raw.validTime, ...(Number.isFinite(validMs) ? { valid_local: localTime(validMs, timeZone) } : {}) } : {}
  } : undefined;
  const sentGround = ground !== undefined ? Math.round(ground) || 0 : undefined;
  const endsMs = summary.forecastEndsAt ? Date.parse(summary.forecastEndsAt) : NaN;
  return { ...context, kind: tasks.length ? 'proposals' : 'no_task', reason: summary.unflyableReason,
    ...detail ? { detail } : {},
    ...Number.isFinite(endsMs) ? { forecast_ends_utc: utcMinute(endsMs), forecast_ends_local: localDateTime(endsMs, timeZone) } : {},
    wing: estimate.polar ?? 'custom', solver_speed_kmh: speed, trim_kmh: estimate.trimSpeedKmh, optimizer_ground_msl_m: estimate.origin.groundM,
    ...sentGround !== undefined && estimate.origin.groundM !== sentGround ? { launch_altitude_msl_m: sentGround } : {},
    launch_height: given !== undefined ? 'given' : site?.launch ? 'catalogue' : 'model_ground',
    launch: site?.launch && { ...launchName(site.launch), attribution: ATTRIBUTION },
    open_bearing_deg: summary.bestBearingDeg, tasks, checks_needed: ['point', 'route'] };
}
