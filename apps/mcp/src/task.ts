import type { PinnedBuild } from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { arrivalInterval, intervalFields, isTrailingHazard } from '@av/client/route/hazards';
import { renderedFrames } from '@av/contracts/publication';
import { DEFAULT_SPEED_KMH } from '@av/client/route/model';
import { hourOf, localDateTime, utcMinute } from './hours.ts';
import { readAirspace, readWave } from './overlays.ts';
import { mapLink, plan } from './plan.ts';
import { readRoute } from './route.ts';
import { AskError, instant, type Options, type Place } from './runs.ts';
import { clearanceWarning, driverLink, geometry, taskInput, taskLink, type Task } from './task-link.ts';
import type { LaunchClient } from './upstream.ts';

/** Snapshot wind and the rain and gust interval containing arrival. */
async function pickupAt(api: LaunchClient, build: PinnedBuild, destination: Place, etaMs: number, validMs: number, options: Options) {
  const { lat, lon } = destination, { timeZone, isUtcFallback } = resolveSiteTimeZone(lat, lon);
  const pickup = {
    available: true, lat, lon, arrival_utc: utcMinute(etaMs), arrival_local: localDateTime(etaMs, timeZone),
    time_zone: timeZone, time_zone_is_utc_fallback: isUtcFallback,
    directions_url: 'https://www.google.com/maps/dir/?api=1&destination=' + lat + ',' + lon
  };
  const loader = api.pointSeries(build, { lat, lon }, { terrain: false, visibility: true });
  try {
    const support = intervalFields(build), mapped = renderedFrames(build.manifest);
    const interval = support.precipTrailing || support.gustTrailing ? arrivalInterval(mapped, etaMs, validMs) : undefined;
    const only = new Set(mapped.filter(f => Date.parse(f.validTime) === validMs || f === interval).map(f => f.id));
    const { frames } = await loader.load('forecast', options.signal, { only });
    const row = frames.find(f => Date.parse(f.validTime) === validMs);
    if (row) {
      const hour = hourOf(row, build, timeZone, true, options.now());
      const period = frames.find(f => f.id === interval?.id);
      const trailing = period === row ? hour : period && hourOf(period, build, timeZone, true, options.now());
      const rain = support.precipTrailing ? trailing : hour, gust = support.gustTrailing ? trailing : hour;
      const wind_10m = { ...hour.wind_10m, gust_mps: gust?.wind_10m.gust_mps, gust_window_h: gust?.wind_10m.gust_window_h };
      const atArrival = <T extends typeof hour.hazards[number]>(snapshot: readonly T[] = [], later: readonly T[] = []) =>
        [...snapshot.filter(h => !isTrailingHazard(h, support)), ...later.filter(h => isTrailingHazard(h, support))];
      const missing_checks = hour.missing_checks.filter(id => id !== 'rain' && id !== 'gust');
      if (rain?.rain_mm_h == null) missing_checks.push('rain');
      if (wind_10m.gust_mps == null) missing_checks.push('gust');
      return { ...pickup, weather: { valid_utc: hour.valid_utc, wind_10m, gust_valid_utc: gust?.valid_utc,
        rain_mm_h: rain?.rain_mm_h, rain_window_h: rain?.rain_window_h, rain_valid_utc: rain?.valid_utc,
        hazards: atArrival(hour.hazards, trailing?.hazards), cautions: atArrival(hour.cautions, trailing?.cautions),
        visibility_m: hour.visibility_m, missing_checks } };
    }
  } catch {
    options.signal.throwIfAborted();
  } finally { loader.dispose(); }
  return { ...pickup, weather: 'unread' };
}

export async function task(api: LaunchClient, args: Task, options: Options & { airspaceTag?: string }) {
  const input = taskInput(args, options.appOrigin);
  const { points, speed_kmh, speed_basis, legSpeeds, dwellS, units } = input;
  const warning = input.routeControlled ? clearanceWarning : {};
  const selected = await plan(api, points[0]!, input, options);
  if (selected.failure) return { ...selected.failure, ...warning, not_assessed: ['route'] };
  const { build, ms, head, frame, timeZone } = selected;
  const { schedule } = input;
  if (schedule && (schedule.model !== build.manifest.model || schedule.buildId !== build.manifest.buildId || schedule.cycle !== Date.parse(build.manifest.cycle))) {
    throw new AskError('The forecast changed. Give speed_kmh and speed_basis for a fresh calculation');
  }
  const landByMs = args.land_by ? instant(args.land_by, timeZone) : undefined;
  if (landByMs !== undefined && landByMs <= ms) throw new AskError('land_by must follow departure');
  const { arrivalMs, ...route } = await readRoute(api, build, { points, startMs: ms, speedKmh: speed_kmh ?? DEFAULT_SPEED_KMH,
    speedBasis: speed_basis, legSpeedsKmh: legSpeeds, dwellS, detail: args.detail, fixed: args.fixed_hour, landByMs, timeZone }, options);
  const last = route.turnpoints.at(-1)!;
  const app_url = taskLink(options, build, frame.validTime, points, args.fixed_hour ? { units, routeControlled: input.routeControlled } : input, ms, legSpeeds, dwellS, input.wing);
  const pickup = !args.pickup ? undefined : route.supported && arrivalMs !== undefined && last.valid_utc && arrivalMs >= options.now()
    ? { ...await pickupAt(api, build, last, arrivalMs, Date.parse(last.valid_utc), options), ...driverLink(app_url, build, arrivalMs) } : { available: false, reason: 'arrival_unconfirmed' };
  const wave = args.wave ? await readWave(api, build, points, frame.id, options) : undefined;
  const airspace = args.airspace ? await readAirspace(points, options, options.airspaceTag
    ? api.airspaceSource(options.appOrigin + '/airspace/' + options.airspaceTag) : undefined) : undefined;
  const frameByMs = args.detail === 'legs' ? new Map(renderedFrames(build.manifest).map(f => [Date.parse(f.validTime), f.validTime])) : undefined;
  return {
    ...head, kind: 'route', ...route, ...warning, pickup, wave, airspace,
    ...airspace?.available ? { not_assessed: route.not_assessed.filter(v => v !== 'airspace').concat(airspace.not_assessed) } : {},
    ...!args.fixed_hour ? { speed_kmh, speed_basis, leg_speeds_kmh: legSpeeds, launch_dwell_s: dwellS,
      schedule_source: legSpeeds || dwellS ? 'link' : undefined } : {},
    land_by_utc: landByMs !== undefined ? utcMinute(landByMs) : undefined,
    land_by_local: landByMs !== undefined ? localDateTime(landByMs, timeZone) : undefined,
    turnpoints: route.turnpoints.map((tp, i) => {
      const valid = tp.valid_utc ? frameByMs?.get(Date.parse(tp.valid_utc)) : undefined;
      return { ...tp, name: points[i]!.name, app_url: valid ? mapLink(options, build, tp, valid, units).href : undefined };
    }),
    geometry: args.detail === 'legs' ? geometry(points) : undefined,
    app_url
  };
}
