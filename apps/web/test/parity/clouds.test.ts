/** The clouds have the base, the top and the cover of v1's windgram, on its recorded days. */
import { expect, it } from 'vitest';
import { read } from '@av/air';
import { EXAMPLES, raw, REAL_DAYS } from '../../../../packages/air/test/skies.ts';
import type { SiteForecast } from '../../../../packages/windgram/src/internal-meteo.ts';
import { analyzeHourCloudLayers } from '../../../../packages/windgram/src/windgram-clouds.ts';
import { hourSampling } from '../../../../packages/windgram/src/windgram-sampling.ts';

/** v2 finds the edge of humid air by bisection, and gives every cumulus this least depth, m. */
const NEAR = 25;
const LEAST = 80;
/** Cloud from the ground up has its base at this height above it in v2, m. */
const LOWEST = 150;
it.each(REAL_DAYS)('are the same on the day of $title', day => {
  const { hours } = raw(day.id) as unknown as SiteForecast;
  const seen = EXAMPLES.find(({ id }) => id === day.id)!.hours.map(read);
  for (const { hour, thermalCloud, layers } of seen) {
    const source = hours.find(({ validAt }) => Date.parse(validAt) === hour.at)!;
    const { layers: all } = analyzeHourCloudLayers(source, hourSampling(source));
    const was = all.find(({ kind }) => kind !== 'stratiform');
    expect(thermalCloud === null).toBe(was === undefined);
    if (thermalCloud && was) {
      expect(Math.abs(thermalCloud.lo - was.baseM)).toBeLessThan(1);
      expect(Math.abs(thermalCloud.hi - Math.max(was.topM, was.baseM + LEAST))).toBeLessThan(NEAR);
      expect(thermalCloud.cover * 100).toBeCloseTo(was.coverPercent, -1);
      continue;
    }
    for (const { saturated, baseM } of all)
      if (saturated && baseM > hour.ground + LOWEST)
        expect(layers.some(({ lo }) => Math.abs(lo - baseM) < NEAR)).toBe(true);
  }
});
