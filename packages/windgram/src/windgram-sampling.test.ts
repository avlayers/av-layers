import { describe, expect, it } from 'vitest';
import annecy from './fixtures/real/annecy.json' with { type: 'json' };
import { loadRealDay, REAL_DAYS } from './fixtures/real.ts';
import type { SiteForecast } from './internal-meteo.ts';
import { minInspectHeightM } from './windgram-hit-test.ts';
import { readWindgram } from './windgram-inspector.ts';
import { hourSampling, sampleHeight } from './windgram-sampling.ts';
import { buildWindgramView } from './windgram-view.ts';

describe('Windgram wind sampling', () => {
  // ICON's lowest native level sits exactly at the 10 m wind's height.
  const hour = (annecy as unknown as SiteForecast).hours[0]!;
  const h10 = hour.modelTerrainM! + 10, native = hour.levels.find(l => l.heightM === h10)!, next = hour.levels.find(l => l.heightM! > h10)!;

  it('reads the 10 m wind at a native level of the same height and interpolates up to the next level', () => {
    expect(native).toBeDefined();
    const { windU, windV } = hourSampling(hour);
    expect(sampleHeight(windU, h10)).toBe(hour.surface.windU);
    expect(sampleHeight(windV, h10)).toBe(hour.surface.windV);
    const mid = (h10 + next.heightM!) / 2;
    expect(sampleHeight(windU, mid)).toBeCloseTo((hour.surface.windU! + next.uWindMps!) / 2, 9);
  });

  it('falls back to the native level without a 10 m wind, and leaves two native levels at one height unavailable', () => {
    const calm = { ...hour, surface: { ...hour.surface, windU: null, windV: null } };
    expect(sampleHeight(hourSampling(calm).windU, h10)).toBe(native.uWindMps);
    const twice = { ...hour, levels: hour.levels.flatMap(l => l === next ? [l, { ...l, uWindMps: l.uWindMps! + 5 }] : [l]) };
    expect(sampleHeight(hourSampling(twice).windU, (h10 + next.heightM!) / 2)).toBeNull();
  });
});

describe('Windgram wind shear at the ground', () => {
  it('measures shear over at least 100 m, so the 10 m wind on ICON hours does not raise a shear caution at the ground every hour of a light day', async () => {
    const day = REAL_DAYS.find(d => d.id === 'annecy')!, forecast = await loadRealDay(day), timeZone = forecast.site.timeZone;
    const view = buildWindgramView(forecast, { unitSystem: 'metric', timeZone, widthPx: 440, hours: { timeZone, dateKey: day.date } });
    expect(view.hours.length).toBe(8);
    let cautions = 0;
    for (let i = 0; i < view.hours.length; i++) {
      const reading = readWindgram(view, i, minInspectHeightM(view, i));
      expect(reading.speedKt).not.toBeNull();
      expect(reading.windShear!.upperM - reading.windShear!.lowerM).toBeGreaterThanOrEqual(100);
      if (reading.windShear!.perKmMps >= 6) cautions++;
    }
    // Over the 30 m bottom layer all 8 hours read 20-44 per km; over 100 m, 2 keep a real gradient.
    expect(cautions).toBeLessThanOrEqual(2);
  });
});
