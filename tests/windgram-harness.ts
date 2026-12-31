// Builders shared by the windgram tests: merged point frames, sounding levels and a point's forecast.
// Every function returns fresh objects.
import type { PinnedBuild, PointFrame } from '@av/client';
import { dateOf, raw } from '../packages/air/test/skies.ts';
import { createPointForecast } from '../packages/windgram/src/from-av-profile.ts';
import { SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';
import type { PublishedForecastHour, SiteForecast } from '../packages/windgram/src/internal-meteo.ts';
import { fixturePointSample, fixtureProfileBuild, fixtureProfileResponse } from './client-point-fixture.ts';

type Layers = PointFrame['layers'];
type Framed = { layers: Layers };

/** Profile frames with the matching sample layers merged in (frames past the sample keep their own layers). */
export function merged<F extends Framed>({ sample, profile }: { sample: { frames: readonly Framed[] }; profile: { frames: readonly F[] } }): F[] {
  return profile.frames.map((frame, i) => {
    const fine = sample.frames[i];
    return fine ? { ...frame, layers: { ...frame.layers, ...fine.layers } } : frame;
  });
}

/** Adds (or replaces) layers as copies of the surface temperature layer with a new value. */
export function add(frame: Framed, values: Record<string, number | null>): void {
  for (const [key, value] of Object.entries(values)) frame.layers[key as keyof Layers] = { ...frame.layers['sfc-temp-c']!, value };
}

export function siteTerrain(elevationM: number, over: Record<string, unknown> = {}) {
  return { elevationM, status: 'valid' as const, interpolated: true, surfaceId: 'gfs-fine', surface: 'DSM', verticalDatum: 'EGM2008', ...over };
}

type ForecastOptions = Parameters<typeof createPointForecast>[2];
type Loaded = Parameters<ReturnType<typeof createPointForecast>>[1];
export function forecastOf(build: PinnedBuild, at: { lat: number; lon: number }, frames: readonly { id: string }[], options?: ForecastOptions) {
  return createPointForecast(build, at, options)(build.manifest.frames, new Map(frames.map(frame => [frame.id, frame])) as unknown as Loaded);
}

/** A recorded day (`packages/air/test/real`) as the forecast of its point, and its local date. */
export function recorded(id: string) {
  const day = raw(id);
  return { id, date: dateOf(day), forecast: day as unknown as SiteForecast };
}

/** The point frame that `hour` of a recorded or constructed day came from. `frame` is its place in a build. */
export function frameOf(hour: PublishedForecastHour, frame: Pick<PointFrame, 'id' | 'validTime' | 'intervalStart' | 'intervalEnd'> = {
  id: hour.validAt, validTime: hour.validAt, intervalStart: hour.validAt, intervalEnd: hour.validAt,
}): PointFrame {
  const { surface, thermalVelocityMps: velocity, thermalTopM, surfaceLclM } = hour;
  const reachesCloud = hour.cuPotentialM != null ? hour.cuPotentialM >= 0 : thermalTopM !== null && surfaceLclM !== null && thermalTopM >= surfaceLclM;
  const support = (velocity !== null && velocity > 0 && reachesCloud ? SUPPORT_CUMULUS : 0) |
    (hour.overdeveloped ? SUPPORT_OVERDEVELOPED : 0) | (hour.cloudCapped ? SUPPORT_CLOUD_CAPPED : 0);
  const cell = (value: number | null | undefined, missing: 'unavailable' | 'no-usable-lift' = 'unavailable', support = 0) => value == null
    ? { status: missing, value: null, support: 0, interpolated: false, surfaceId: 'gfs-fine' }
    : { status: 'valid' as const, value, support, interpolated: false, surfaceId: 'gfs-fine' };
  return {
    ...frame,
    layers: {
      'usable-lift-msl': cell(hour.mapLift.mslM, 'no-usable-lift'), 'usable-lift-agl': cell(hour.mapLift.aglM, 'no-usable-lift'),
      'surface-lcl-msl': cell(surfaceLclM), 'thermal-velocity': cell(velocity, 'unavailable', support), 'thermal-top-msl': cell(thermalTopM),
      'sfc-temp-c': cell(surface.temperatureC), 'sfc-dewpoint-c': cell(surface.dewPointC),
      'wind-10m-u': cell(surface.windU), 'wind-10m-v': cell(surface.windV), 'wind-gust-10m': cell(surface.windGustMps),
    },
    profile: { status: 'valid', modelTerrainM: hour.modelTerrainM ?? 0, surfacePressureHpa: hour.surfacePressureHpa ?? 1013, levels: [...hour.levels] },
    derived: {
      effectiveCloudLimitM: hour.effectiveCloudLimitM, mixedLayerLclM: hour.mixedLayerLclM ?? null, cuPotentialM: hour.cuPotentialM ?? null,
      cloudCapped: hour.cloudCapped ?? false, overdeveloped: hour.overdeveloped ?? false,
    },
  } as unknown as PointFrame;
}

export const point = { lat: 37.65, lon: -79.8 };

/** A profile build over `hours` with its sample and profile responses at `point`, and that point's forecast. */
export function fixture(hours: readonly number[], mapFrameCount = hours.length) {
  const build = fixtureProfileBuild({ frameHours: hours, mapFrameCount });
  const url = `https://api.test/point?lat=${point.lat}&lon=${point.lon}&frame=${build.manifest.frames.map(frame => frame.id).join(',')}&layers=`;
  const sample = fixturePointSample(build, url + 'usable-lift-msl,usable-lift-agl');
  const profile = fixtureProfileResponse(build, url + 'thermal-top-msl,pbl-height-agl,thermal-velocity,sfc-temp-c,wind-gust-10m,cloud-cover-total,cloud-cover-low');
  const forecast = (frames: readonly PointFrame[]) => forecastOf(build, point, frames);
  return { build, sample, profile, forecast };
}
