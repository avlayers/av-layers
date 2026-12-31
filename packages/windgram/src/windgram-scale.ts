// The chart's vertical extent: ground to above the day's lift, cloud and reachable wave.

import type { PublishedForecastHour } from './internal-meteo.ts';
import { WAVE_RAIN_MM_H, WAVE_ASCENT_MIN_MPS, waveVelocityMps } from './windgram-atmosphere.ts';
import { effectiveHourGroundM, effectiveHourUsableLiftTopM } from './windgram-climb.ts';
import { classifyConvectiveCloudRegime, convectiveCloudBaseM, CU_TOP_REACH_M } from './windgram-clouds.ts';
import { finiteScalar } from './windgram-format.ts';
import { hourSampling } from './windgram-sampling.ts';

/** Wave ascent raises the soaring band only up to this height above the floor: higher wave is out of a pilot's reach and is clipped. */
const WAVE_REACH_M = 2000;

/** Floor and top of a full profile or, unless `heightRange` is `'full'`, of the soaring band. */
export function buildWindgramVerticalScale(
  hours: readonly PublishedForecastHour[],
  heightRange?: 'soaring' | 'full',
): { floorM: number; topM: number } {
  const known = (values: (number | null)[]) => values.filter((value): value is number => value !== null);
  const grounds = known(hours.map(hour => hour.modelTerrainM));
  const fineTerrain = known(hours.map(hour => hour.fineTerrainM ?? null));
  const liftTops = known(hours.map(hour => hour.mapLift.mslM));
  const nativeLiftTops = known(hours.map(hour => hour.nativeUsableLiftTopM ?? null));
  const heights = known(hours.flatMap(hour => hour.levels.map(level => level.heightM)));
  const referenceHeights = [...grounds, ...fineTerrain, ...heights, ...liftTops, ...nativeLiftTops];
  // Anchor chart floor at real site ground when known (clipping underground air below site ground);
  // otherwise anchor at native model ground, adding 50 m room only for sub-ground or isolated ceilings.
  const floorM = fineTerrain.length
    ? Math.min(...fineTerrain, ...liftTops.filter(h => h < Math.min(...fineTerrain)).map(h => h - 25))
    : grounds.length
      ? Math.min(...grounds, ...liftTops.filter(h => h < Math.min(...grounds) + 50).map(h => h - 50))
      : referenceHeights.length
        ? Math.min(...referenceHeights, ...liftTops.map(height => height - 50))
        : 0;
  // A diagnosed parcel can extend past the last published pressure level.
  let highest = Math.max(floorM + 800, ...referenceHeights);
  if (heightRange === 'full') {
    for (const hour of hours) {
      const base = convectiveCloudBaseM(hour);
      if (base !== null) highest = Math.max(highest, finiteScalar(hour.thermalTopM) ?? base, base + (finiteScalar(hour.cuPotentialM) ?? 0));
    }
  }
  const fullTopM = highest + (highest - floorM) * 0.04;
  if (heightRange === 'full') return { floorM, topM: fullTopM };

  // Reachable ascent the chart draws as wave lift (same gate as the drawn field).
  const waveTops = hours.flatMap(hour => {
    const precip = finiteScalar(hour.surface.precipitationMmHr);
    if (precip !== null && precip >= WAVE_RAIN_MM_H) return [];
    const levels = hour.levels.filter((l): l is typeof l & { heightM: number } =>
      l.omegaPaS !== null && Number.isFinite(l.omegaPaS) && l.heightM !== null && Number.isFinite(l.heightM) && l.heightM <= floorM + WAVE_REACH_M);
    if (!levels.length) return [];
    const lapseNodes = hourSampling(hour).lapseCPer1000Ft;
    const thermalCeilingM = effectiveHourUsableLiftTopM(hour) ?? effectiveHourGroundM(hour) ?? floorM;
    return levels.filter(l => waveVelocityMps(l, thermalCeilingM, lapseNodes) >= WAVE_ASCENT_MIN_MPS).map(l => l.heightM);
  });
  const soaringTops = liftTops.length ? liftTops : nativeLiftTops;
  const activeCuTops = known(
    hours.map(hour => {
      if (classifyConvectiveCloudRegime(hour) === 'none') return null;
      const limits = [hour.effectiveCloudLimitM, hour.surfaceLclM].filter((v): v is number => v !== null && Number.isFinite(v));
      if (!limits.length) return null;
      const baseM = Math.min(...limits);
      const liftTop = hour.mapLift.mslM ?? hour.nativeUsableLiftTopM ?? null;
      const top = Math.max(hour.thermalTopM ?? -Infinity, liftTop ?? -Infinity);
      return Number.isFinite(top) ? Math.min(Math.max(baseM + 200, top), baseM + CU_TOP_REACH_M, floorM + 4500) : null;
    }),
  );
  const peakM = Math.max(floorM, ...grounds, ...fineTerrain, ...soaringTops, ...activeCuTops, ...waveTops);
  const focusedTopM = Math.ceil(Math.max(floorM + 1000, peakM + Math.max(500, (peakM - floorM) * 0.25)) / 250) * 250;
  const topM = Math.min(fullTopM, focusedTopM);

  return { floorM, topM };
}
