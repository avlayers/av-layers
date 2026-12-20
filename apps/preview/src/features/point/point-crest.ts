import { deriveTerrainM, sampleFrameWindAtMsl, type PinnedBuild, type PointFrame, type PointSeries } from '@av/client';
import { ALOFT_M } from '../sites/launch-fit';

/** Terrain holds across the point series, including hours without usable lift. */
export function windGround(series: PointSeries | null | undefined, build: PinnedBuild, launchM?: number, terrain = series?.siteTerrain) {
  if (terrain?.status === 'valid' && terrain.elevationM !== null) return terrain.elevationM;
  let modelM: number | null = null;
  for (const frame of series?.frames ?? []) {
    const fineM = deriveTerrainM(frame, build);
    if (fineM !== null) return fineM;
    modelM ??= frame.profile?.modelTerrainM ?? null;
  }
  return launchM ?? modelM;
}

/** Undefined keeps the model's 750 m wind. Null means the higher crest has no usable sample. */
export function crestWind(frame: PointFrame, groundM: number | null) {
  const modelM = frame.profile?.status === 'valid' ? frame.profile.modelTerrainM : null;
  if (modelM === null || groundM === null || !(groundM > modelM)) return undefined;
  const wind = sampleFrameWindAtMsl(frame, groundM + ALOFT_M, modelM);
  return wind ? { mps: wind.mps, fromDeg: wind.fromDeg ?? 0 } : null;
}
