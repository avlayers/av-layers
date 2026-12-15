import { describe, expect, it } from 'vitest';
import { buildWindgramVerticalScale } from '../windgram-scale.ts';
import { buildWindgramView } from '../windgram-view.ts';
import { SCENARIOS } from './scenarios.ts';
import { FIXTURE_SITE, scenarioForecast } from './sounding.ts';

const forecasts = new Map(SCENARIOS.map(s => [s.id, scenarioForecast(s)]));
/** Largest non-null reading over the day; throws when every hour lacks it. */
const peak = (id: string, read: (hour: ReturnType<typeof scenarioForecast>['hours'][number]) => number | null | undefined) => {
  const values = forecasts.get(id)!.hours.map(read).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (!values.length) throw new Error(`${id}: no value`);
  return Math.max(...values);
};
const soaringView = (id: string) => {
  const s = SCENARIOS.find(x => x.id === id)!;
  return buildWindgramView(forecasts.get(id)!, { unitSystem: 'metric', timeZone: FIXTURE_SITE.timeZone, heightRange: 'soaring', hours: { timeZone: FIXTURE_SITE.timeZone, dateKey: s.date } });
};
const agl = (id: string) => peak(id, h => h.thermalTopM === null ? null : h.thermalTopM - h.modelTerrainM!);

describe('windgram fixture scenarios', () => {
  it('builds valid, chartable columns for every scenario', () => {
    expect(new Set(SCENARIOS.map(s => s.id)).size).toBe(SCENARIOS.length);
    for (const s of SCENARIOS) {
      const forecast = forecasts.get(s.id)!;
      expect(forecast.hours).toHaveLength(24);
      for (const { levels } of forecast.hours) {
        levels.forEach((level, i) => {
          if (i) expect(level.pressureHpa!).toBeLessThan(levels[i - 1]!.pressureHpa!);
        });
      }
      const view = buildWindgramView(forecast, { unitSystem: 'metric', timeZone: FIXTURE_SITE.timeZone, heightRange: 'soaring', hours: { timeZone: FIXTURE_SITE.timeZone, dateKey: s.date } });
      expect(view.hours.length, s.id).toBeGreaterThan(8);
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
    expect(peak('shear-no-lift', h => h.layerWind?.surfaceToTopShearMps)).toBeGreaterThan(8);
    expect(peak('overdevelopment', h => h.surface.capeJkg)).toBeGreaterThan(2500);
    expect(forecasts.get('overdevelopment')!.hours.some(h => h.overdeveloped)).toBe(true);
    expect(soaringView('mountain-wave').fields.some(f => f.className.startsWith('wg-wave-'))).toBe(true);
    const sky = soaringView('cirrus-shield').skyCoverSpans; // cirrus all day, altostratus after 14 h
    expect(sky?.map(span => span.tier)).toEqual(['bkn', 'ovc']);
    const seaBreeze = forecasts.get('sea-breeze')!.hours;
    expect(seaBreeze[11]!.surface.windDirectionDeg).toBeGreaterThan(270);
    expect(seaBreeze[16]!.surface.windDirectionDeg).toBeLessThan(180);
  });

  it('leaves a gap above the 16:00 cumulus under a separate deck', () => {
    const view = soaringView('cu-under-deck');
    const hour = view.hours.findIndex(h => h.label === '16');
    const { convectiveLayer, layers } = view.cloudAnalyses![hour]!;
    const top = convectiveLayer!.topM;
    const base = layers.find(l => l.baseM > top)!.baseM;
    expect([top, base, base - top].map(Math.round)).toEqual([2179, 2308, 129]);
  });

  it('keeps the soaring band to reachable lift and wave, never the whole profile', () => {
    const wave = forecasts.get('mountain-wave')!.hours; // ascent 1.5-7 km over 600 m ground
    expect(buildWindgramVerticalScale(wave, 'full').topM).toBeGreaterThan(8000);
    expect(buildWindgramVerticalScale(wave, 'soaring').topM).toBeLessThanOrEqual(3500);
    const unknown = forecasts.get('ridge-wind')!.hours.map(h => ({ ...h, mapLift: { ...h.mapLift, mslM: null }, nativeUsableLiftTopM: null, thermalVelocityMps: null }));
    const band = buildWindgramVerticalScale(unknown, 'soaring');
    expect(band.topM - band.floorM).toBeLessThanOrEqual(1500);
  });
});
