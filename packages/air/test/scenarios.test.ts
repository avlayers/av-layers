import { describe, expect, it } from 'vitest';
import { scenarioForecast } from './scenario.ts';
import { SCENARIOS } from './scenarios.ts';

const forecasts = new Map(SCENARIOS.map(s => [s.id, scenarioForecast(s)]));
/** Largest non-null reading over the day; throws when every hour lacks it. */
const peak = (
  id: string,
  read: (hour: ReturnType<typeof scenarioForecast>['hours'][number]) => number | null | undefined
) => {
  const values = forecasts
    .get(id)!
    .hours.map(read)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (!values.length) throw new Error(`${id}: no value`);
  return Math.max(...values);
};
const agl = (id: string) => peak(id, h => (h.thermalTopM === null ? null : h.thermalTopM - h.modelTerrainM!));

describe('constructed days', () => {
  it('builds 24 hours with decreasing pressure for each scenario', () => {
    expect(forecasts.size).toBe(SCENARIOS.length);
    for (const [id, { hours }] of forecasts) {
      expect(hours, id).toHaveLength(24);
      expect(
        hours.every(
          ({ levels }) =>
            levels.length > 0 && levels.every((level, i) => i === 0 || level.pressureHpa! < levels[i - 1]!.pressureHpa!)
        ),
        id
      ).toBe(true);
    }
  });

  it('shows the contrast each scenario names', () => {
    expect(agl('spring-thermic')).toBeGreaterThan(2000);
    expect(peak('spring-thermic', h => h.cuPotentialM)).toBeGreaterThan(0);
    expect(peak('blue-day', h => h.cuPotentialM)).toBeLessThan(0);
    expect(agl('high-desert')).toBeGreaterThan(3500);
    expect(agl('inversion-cap')).toBeLessThan(1100);
    expect(peak('stable-winter', h => h.mapLift.aglM)).toBeLessThan(400);
    expect(peak('stratus-overcast', h => h.surface.cloudCoverLowPercent)).toBe(100);
    expect(peak('overdevelopment', h => h.surface.capeJkg)).toBeGreaterThan(2500);
    expect(forecasts.get('overdevelopment')!.hours.some(h => h.overdeveloped)).toBe(true);
    expect(forecasts.get('overdevelopment')!.hours.some(h => (h.stormLevel ?? 0) > 0)).toBe(true);
    expect(forecasts.get('loaded-gun')!.hours.some(h => (h.stormLevel ?? 0) > 0)).toBe(true);
    const seaBreeze = forecasts.get('sea-breeze')!.hours;
    expect(seaBreeze[11]!.surface.windDirectionDeg).toBeGreaterThan(270);
    expect(seaBreeze[16]!.surface.windDirectionDeg).toBeLessThan(180);
  });
});
