import { deriveTerrainM, sampleFrameWindAtMsl, type PinnedBuild, type PointFrame, type PointSeries } from '@av/client';
import type { WindReference } from '../wind/wind-model';
import { ALOFT_M } from '../sites/launch-fit';

/** Terrain holds across the point series, including hours without usable lift. */
export function windGround(series: PointSeries | null | undefined, build: PinnedBuild, launchM?: number, terrain = series?.siteTerrain) {
  if (terrain?.status === 'valid' && terrain.elevationM !== null && Number.isFinite(terrain.elevationM)) return terrain.elevationM;
  let modelM: number | null = null;
  for (const frame of series?.frames ?? []) {
    const fineM = deriveTerrainM(frame, build);
    if (fineM !== null) return fineM;
    modelM ??= frame.profile?.modelTerrainM ?? null;
  }
  return launchM ?? modelM;
}

/** Numeric stops share the map's 10 m anchor. Only an explicit MSL reading can interpolate below it in a valley. */
export function levelWind(frame: PointFrame, groundM: number | null, height: number, reference: WindReference) {
  const modelM = frame.profile?.status === 'valid' ? frame.profile.modelTerrainM : null;
  if (modelM === null) return null;
  const target = reference === 'agl' ? (groundM ?? modelM) + height : height;
  if (target < modelM + 10) return reference === 'agl' ? null : sampleFrameWindAtMsl(frame, target, groundM);
  return sampleFrameWindAtMsl(frame, target);
}

export function crestWind(frame: PointFrame, groundM: number | null) {
  const wind = levelWind(frame, groundM, ALOFT_M, 'agl');
  return wind ? { mps: wind.mps, fromDeg: wind.fromDeg ?? 0 } : null;
}
