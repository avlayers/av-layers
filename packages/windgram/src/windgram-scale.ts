// The chart's vertical extent: ground to above the day's lift, cloud and ascent.

import { windFromComponents } from '@av/soaring';
import type { PublishedForecastHour } from './internal-meteo.ts';
import {
  omegaToVerticalVelocityMps,
  WAVE_ASCENT_MIN_MPS,
  WAVE_MIN_WIND_KT,
} from './windgram-atmosphere.ts';
import { classifyConvectiveCloudRegime } from './windgram-clouds.ts';
import { finiteScalar, mpsToKnots } from './windgram-format.ts';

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
  const waveTops = known(
    hours.flatMap(hour => {
      const precip = finiteScalar(hour.surface.precipitationMmHr);
      if (precip !== null && precip >= 0.08) return [];
      return hour.levels.map(l => {
        if (l.omegaPaS === null || !Number.isFinite(l.omegaPaS)) return null;
        if (l.heightM === null || !Number.isFinite(l.heightM) || l.heightM > 7500) return null;
        const w = omegaToVerticalVelocityMps(l.omegaPaS, l.temperatureC, l.pressureHpa, l.heightM);
        if (w === null || w < WAVE_ASCENT_MIN_MPS) return null;
        const wind = windFromComponents(finiteScalar(l.uWindMps), finiteScalar(l.vWindMps));
        const speedKt = wind.speedMps === null ? null : mpsToKnots(wind.speedMps);
        if (speedKt !== null && speedKt < WAVE_MIN_WIND_KT) return null;
        return l.heightM;
      });
    }),
  );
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
  const highest = Math.max(floorM + 800, ...referenceHeights);
  const fullTopM = highest + (highest - floorM) * 0.04;

  const soaringTops = liftTops.length ? liftTops : nativeLiftTops;
  const activeCuTops = known(
    hours.map(hour => {
      if (classifyConvectiveCloudRegime(hour) === 'none') return null;
      const limits = [hour.effectiveCloudLimitM, hour.surfaceLclM].filter((v): v is number => v !== null && Number.isFinite(v));
      if (!limits.length) return null;
      const baseM = Math.min(...limits);
      const liftTop = hour.mapLift.mslM ?? hour.nativeUsableLiftTopM ?? null;
      const top = Math.max(hour.thermalTopM ?? -Infinity, liftTop ?? -Infinity);
      return Number.isFinite(top) ? Math.min(Math.max(baseM + 200, top), baseM + 1000, floorM + 4500) : null;
    }),
  );
  const peakM = Math.max(floorM, ...grounds, ...fineTerrain, ...soaringTops, ...activeCuTops, ...waveTops);
  const focusedTopM = Math.ceil(Math.max(floorM + 1000, peakM + Math.max(500, (peakM - floorM) * 0.25)) / 250) * 250;
  const calmDay = hours.length > 0 && hours.every(hour => hour.thermalVelocityMps === 0);
  const topM = heightRange !== 'full' && (soaringTops.length || waveTops.length || calmDay) ? Math.min(fullTopM, focusedTopM) : fullTopM;

  return { floorM, topM };
}
