/** The climb rate at every height is the one of v1's windgram, for its recorded days. */
import { expect, it } from 'vitest';
import { climbAt } from '@av/air';
import { raw, REAL_DAYS } from '../../../../packages/air/test/skies.ts';
import { usable } from '../../../../packages/feed/src/live/air.ts';
import type { SiteForecast } from '../../../../packages/windgram/src/internal-meteo.ts';
import {
  effectiveHourGroundM,
  estimateThermalClimbAtHeight
} from '../../../../packages/windgram/src/windgram-climb.ts';

const SHARES = [0.05, 0.2, 0.31, 0.5, 0.8, 0.97];
it('is the same on all recorded days', () => {
  const days = REAL_DAYS.map(({ id }) => raw(id) as unknown as SiteForecast);
  let compared = 0;
  for (const hour of days.flatMap(({ hours }) => hours)) {
    const { mslM: dry, aglM: depth } = hour.mapLift;
    const { thermalVelocityMps: velocity, effectiveCloudLimitM: base } = hour;
    if (dry === null || depth === null || velocity === null || !velocity) continue;
    const { top, mixed } = usable({ velocity, top: dry, depth, isNone: false, base });
    const ground = effectiveHourGroundM(hour)!;
    if (top === null || top <= ground) continue;
    const options = { modelTerrainM: hour.modelTerrainM, dryUsableTopM: dry };
    for (const share of SHARES) {
      const z = ground + (top - ground) * share;
      const was = estimateThermalClimbAtHeight(z, ground, top, hour.thermalTopM, base, velocity, options);
      expect(climbAt(mixed ? { top, mixed } : null, z)).toBeCloseTo(was.estimatedClimbMps ?? 0, 1);
      compared++;
    }
  }
  expect(compared).toBeGreaterThan(300);
});
