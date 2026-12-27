/** The clouds have the base, the top and the cover of v1's windgram, on its recorded days. */
import { expect, it } from 'vitest';
import { read } from '@av/sky';
import { EXAMPLES } from '../../../../packages/sky/test/skies.ts';
import { loadRealDay, REAL_DAYS } from '../../../../packages/windgram/src/fixtures/real.ts';
import { analyzeHourCloudLayers } from '../../../../packages/windgram/src/windgram-clouds.ts';
import { hourSampling } from '../../../../packages/windgram/src/windgram-sampling.ts';

/** v2 finds the edge of humid air by bisection, and gives every cumulus this least depth, m. */
const NEAR = 25;
const LEAST = 80;
/** Cloud from the ground up has its base at this height above it in v2, m. */
const LOWEST = 150;
it.each(REAL_DAYS)('are the same on the day of $title', async day => {
  const { hours } = await loadRealDay(day);
  const seen = EXAMPLES.find(({ id }) => id === day.id)!.hours.map(read);
  for (const { hour, thermalCloud, layers } of seen) {
    const source = hours.find(({ validAt }) => Date.parse(validAt) === hour.at)!;
    const { convectiveLayer: was, layers: all } = analyzeHourCloudLayers(source, hourSampling(source));
    expect(thermalCloud === null).toBe(was === null);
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
