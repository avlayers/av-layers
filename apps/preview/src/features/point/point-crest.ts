import { deriveTerrainM, sampleFrameWindAtMsl, type PinnedBuild, type PointFrame, type PointSeries } from '@av/client';
import { ALOFT_M } from '../sites/launch-fit';

export function windGround(frame: PointFrame, build: PinnedBuild, terrain: PointSeries['siteTerrain'], launchM?: number) {
  return (terrain?.status === 'valid' ? terrain.elevationM : null) ?? deriveTerrainM(frame, build) ?? launchM ?? frame.profile?.modelTerrainM ?? null;
}

/** Undefined keeps the model's 750 m wind. Null means the higher crest has no usable sample. */
export function crestWind(frame: PointFrame, groundM: number | null) {
  const modelM = frame.profile?.status === 'valid' ? frame.profile.modelTerrainM : null;
  if (modelM === null || groundM === null || !(groundM > modelM)) return undefined;
  const wind = sampleFrameWindAtMsl(frame, groundM + ALOFT_M, modelM);
  return wind ? { mps: wind.mps, fromDeg: wind.fromDeg ?? 0 } : null;
}
