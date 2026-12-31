import { SURFACE_WIND_AGL_M } from '@av/soaring/parameters';
import { CLOUD_SUPPORT_MASK, cloudBandTops, type LayerId } from '@av/contracts/layers';
import {
  isUtcZone,
  pointMapLift,
  precipWindowHours,
  assessHour,
  boltLevel,
  type GeoPoint,
  type PinnedBuild,
  type PointFrame,
  type PointTerrain,
} from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { renderedFrames } from '@av/contracts/publication';
import {
  SINK_RATE_MPS,
  STAR_RATING_PARAMETERS,
  usableLiftTopM,
  windFromComponents,
} from '@av/soaring';
import { siteFineTerrainM } from './airspace-limit.ts';
import type { PublishedForecastHour, SiteForecast } from './internal-meteo.ts';

/**
 * Computes the maximum vector wind difference from 10 m surface wind across resolved levels
 * inside the convective or boundary layer, keeping public endpoint shear untouched.
 */
function computeMaxDepartureFromSurfaceMps(args: {
  modelTerrainM: number | null;
  windU10: number | null;
  windV10: number | null;
  thermalTopM: number | null;
  thermalVelocityMps: number | null;
  pblHeightM: number | null;
  levels: PublishedForecastHour['levels'];
}): number | null {
  const { modelTerrainM, windU10, windV10, thermalTopM, thermalVelocityMps, pblHeightM, levels } = args;
  if (
    modelTerrainM === null ||
    windU10 === null ||
    windV10 === null ||
    !Number.isFinite(modelTerrainM) ||
    !Number.isFinite(windU10) ||
    !Number.isFinite(windV10)
  ) {
    return null;
  }
  const hasConvectiveTop =
    thermalTopM !== null &&
    Number.isFinite(thermalTopM) &&
    (thermalTopM > modelTerrainM || (thermalTopM === modelTerrainM && (thermalVelocityMps ?? 0) > 0));
  const layerTopM = hasConvectiveTop
    ? thermalTopM
    : pblHeightM !== null && Number.isFinite(pblHeightM) && pblHeightM >= 0
      ? modelTerrainM + pblHeightM
      : thermalTopM === modelTerrainM
        ? modelTerrainM
        : null;
  if (layerTopM === null || layerTopM < modelTerrainM) return null;
  if (layerTopM === modelTerrainM) return 0;

  const surfaceAnchorM = Math.min(layerTopM, modelTerrainM + SURFACE_WIND_AGL_M);
  if (layerTopM <= surfaceAnchorM) return 0;

  let z = surfaceAnchorM;
  let u = windU10;
  let v = windV10;
  let maxDeparture = 0;
  for (const level of levels) {
    if (level.heightM !== null && Number.isFinite(level.heightM) && level.heightM <= surfaceAnchorM) {
      continue;
    }
    const upperZ = level.heightM;
    const upperU = level.uWindMps;
    const upperV = level.vWindMps;
    if (
      upperZ === null ||
      !Number.isFinite(upperZ) ||
      upperZ <= z ||
      upperU === null ||
      upperV === null ||
      !Number.isFinite(upperU) ||
      !Number.isFinite(upperV)
    ) {
      return null;
    }
    const nextZ = Math.min(layerTopM, upperZ);
    const fraction = (nextZ - z) / (upperZ - z);
    const nextU = u + fraction * (upperU - u);
    const nextV = v + fraction * (upperV - v);
    maxDeparture = Math.max(maxDeparture, Math.hypot(nextU - windU10, nextV - windV10));
    if (upperZ >= layerTopM) return maxDeparture;
    z = nextZ;
    u = nextU;
    v = nextV;
  }
  return null;
}

function chartHour(
  validAt: string,
  frame: PointFrame | undefined,
  build: PinnedBuild,
  fineTerrainM: number | null,
): PublishedForecastHour {
  const read = (layer: LayerId) => {
    const cell = frame?.layers[layer];
    return cell?.status === 'valid' ? cell.value : null;
  };
  const profile = frame?.profile;
  const diagnostics = frame?.derived;
  const u10 = read('wind-10m-u'), v10 = read('wind-10m-v');
  const wind = windFromComponents(u10, v10);
  // Prefer the sampled (4-donor bilinear) 10 m wind components over the single-donor profile diagnostic.
  const surfaceWind = wind.speedMps !== null
    ? wind
    : diagnostics?.wind10mSpeedMps != null
      ? { speedMps: diagnostics.wind10mSpeedMps, directionDeg: diagnostics.wind10mDirDeg ?? null }
      : wind;
  const modelTerrainM = profile?.modelTerrainM ?? null;
  const mapLift = pointMapLift(frame, build);
  const thermalTopM = read('thermal-top-msl');
  const thermalVelocityMps = read('thermal-velocity');
  const thermalSupport = (frame?.layers['thermal-velocity']?.support ?? 0) & CLOUD_SUPPORT_MASK;
  const pblHeightM = read('pbl-height-agl');
  const effectiveCloudLimitM = diagnostics?.effectiveCloudLimitM ?? null;
  const levels = profile?.status === 'valid' ? profile.levels : [];
  const nativeUsableLiftTopM = mapLift.mslM !== null
    ? null
    // Native fallback only where the fine surface is 'unavailable'; other statuses stay explicit.
    : mapLift.msl?.status && mapLift.msl.status !== 'unavailable'
      ? null
      : usableLiftTopM({ terrainM: modelTerrainM, thermalTopM, thermalVelocityMps, effectiveCloudLimitM }, SINK_RATE_MPS, true);
  const maxDepartureFromSurfaceMps = diagnostics
    ? computeMaxDepartureFromSurfaceMps({
        modelTerrainM,
        windU10: u10,
        windV10: v10,
        thermalTopM,
        thermalVelocityMps,
        pblHeightM,
        levels,
      })
    : null;

  return {
    validAt,
    ...(!frame && { unsampled: true }),
    modelTerrainM,
    fineTerrainM,
    surfacePressureHpa: profile?.surfacePressureHpa ?? null,
    mapLift,
    surface: {
      temperatureC: read('sfc-temp-c'),
      dewPointC: read('sfc-dewpoint-c'),
      windSpeedMps: surfaceWind.speedMps,
      windDirectionDeg: surfaceWind.directionDeg,
      windU: u10,
      windV: v10,
      windGustMps: read('wind-gust-10m'),
      precipitationMmHr: read('precip-rate'),
      capeJkg: read('cape-jkg'),
      pblHeightM,
      cloudCoverTotalPercent: read('cloud-cover-total'),
      cloudCoverLowPercent: read('cloud-cover-low'),
      cloudCoverMidPercent: read('cloud-cover-mid'),
      cloudCoverHighPercent: read('cloud-cover-high'),
    },
    cloudBandTops: cloudBandTops(build.manifest.model),
    levels,
    thermalTopM,
    nativeUsableLiftTopM,
    thermalVelocityMps,
    surfaceLclM: read('surface-lcl-msl'),
    mixedLayerLclM: diagnostics?.mixedLayerLclM ?? null,
    effectiveCloudLimitM,
    cuPotentialM: diagnostics?.cuPotentialM ?? null,
    buoyancyShearRatio: diagnostics?.buoyancyShearRatio ?? null,
    overdeveloped: diagnostics?.overdeveloped ?? null,
    cloudCapped: diagnostics?.cloudCapped ?? null,
    ...(thermalSupport ? { cloudSupport: thermalSupport } : {}),
    ...(diagnostics?.belowGroundBridgeExceeded !== undefined ? { belowGroundBridgeExceeded: diagnostics.belowGroundBridgeExceeded } : {}),
    ...(frame && precipWindowHours(build, frame) !== null ? { precipWindowH: precipWindowHours(build, frame) } : {}),
    stormLevel: frame ? boltLevel(assessHour(frame, build)) : null,
    layerWind: diagnostics
      ? {
          meanSpeedMps: diagnostics.blMeanWindSpeedMps,
          meanDirectionDeg: diagnostics.blMeanWindDirDeg,
          topSpeedMps: diagnostics.blTopWindSpeedMps,
          topDirectionDeg: diagnostics.blTopWindDirDeg,
          surfaceToTopShearMps: diagnostics.blWindShearMps,
          maxDepartureFromSurfaceMps,
        }
      : null,
  };
}

type ScheduledFrame = { readonly id: string; readonly validTime: string };

interface CreatePointForecastOptions {
  readonly timeZone?: string;
  readonly siteTerrain?: PointTerrain | null;
}

/** Keep chart hours and resolved fine-surface elevation for the lifetime of one pinned point. */
export function createPointForecast(build: PinnedBuild, point: GeoPoint, options?: CreatePointForecastOptions) {
  const layers = build.manifest.descriptors.layers;
  const cape = layers['cape-jkg']?.definition;
  const capeFactor = cape?.kind === 'cape' && cape.parcel === 'mixed-layer' ? STAR_RATING_PARAMETERS.mixedLayerCapeFactor : 1;
  const gust = layers['wind-gust-10m'], precipitation = layers['precip-rate'];
  const { lat, lon } = point;
  const siteTz = options?.timeZone
    ? {
        timeZone: options.timeZone,
        isUtcFallback: isUtcZone(options.timeZone),
      }
    : resolveSiteTimeZone(lat, lon);
  const metadata: Omit<SiteForecast, 'hours'> = {
    model: build.manifest.model,
    site: {
      latitude: lat,
      longitude: lon,
      timeZone: siteTz.timeZone,
      ...(siteTz.isUtcFallback ? { isUtcFallback: true } : {}),
    },
    semantics: {
      capeLabel: layers['cape-jkg']?.label,
      capeFactor,
      gust: gust ? gust.timeSupport === 'interval-maximum' ? 'hourMax' : 'instant' : null,
      precipitation: precipitation ? precipitation.timeSupport === 'valid-time' ? 'instantRate' : 'windowMeanRate' : null,
    },
  };
  let pinnedSiteTerrain: PointTerrain | null | undefined = options?.siteTerrain;
  const mapFrames = new Set(renderedFrames(build.manifest).map(frame => frame.id));
  const cache = new Map<string, { frame: PointFrame | undefined; fineTerrainM: number | null; hour: PublishedForecastHour }>();
  return (
    frames: readonly ScheduledFrame[],
    loaded: ReadonlyMap<string, PointFrame>,
    siteTerrain?: PointTerrain | null,
  ): SiteForecast => {
    if (siteTerrain !== undefined) pinnedSiteTerrain = siteTerrain;
    return {
      ...metadata,
      hours: frames.map(({ id, validTime }) => {
        const frame = loaded.get(id);
        const effectiveFineTerrainM = frame ? siteFineTerrainM(pinnedSiteTerrain, frame) : null;
        const cached = cache.get(id);
        if (
          cached &&
          cached.frame === frame &&
          cached.fineTerrainM === effectiveFineTerrainM &&
          cached.hour.validAt === validTime
        ) {
          return cached.hour;
        }
        if (cached && cached.frame === frame && cached.hour.validAt === validTime) {
          const hour = { ...cached.hour, fineTerrainM: effectiveFineTerrainM };
          cache.set(id, { frame, fineTerrainM: effectiveFineTerrainM, hour });
          return hour;
        }
        const chart = chartHour(validTime, frame, build, effectiveFineTerrainM);
        const hour = mapFrames.has(id) ? chart : { ...chart, outlook: true };
        cache.set(id, { frame, fineTerrainM: effectiveFineTerrainM, hour });
        return hour;
      }),
    };
  };
}
