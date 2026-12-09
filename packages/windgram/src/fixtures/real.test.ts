import { describe, expect, it } from 'vitest';
import type { SiteForecast } from '../internal-meteo.ts';
import { buildWindgramView } from '../windgram-view.ts';
import { loadRealDay, REAL_DAYS } from './real.ts';

const days = new Map(await Promise.all(REAL_DAYS.map(async day => [day.id, { day, forecast: await loadRealDay(day) }] as const)));
const view = (id: string) => {
  const { day, forecast } = days.get(id)!;
  const timeZone = forecast.site.timeZone;
  return buildWindgramView(forecast, { unitSystem: 'metric', timeZone, heightRange: 'soaring', hours: { timeZone, dateKey: day.date } });
};
const hours = (id: string): SiteForecast['hours'] => view(id).sourceHours;
const most = (id: string, read: (hour: SiteForecast['hours'][number]) => number | null | undefined) =>
  Math.max(...hours(id).map(read).filter((v): v is number => typeof v === 'number' && Number.isFinite(v)));
const fields = (id: string) => new Set(view(id).fields.map(field => field.className));

describe('real Windgram examples', () => {
  it('draw a profiled soaring day for every example', () => {
    expect(new Set(REAL_DAYS.map(day => day.id)).size).toBe(REAL_DAYS.length);
    for (const { id } of REAL_DAYS) expect(hours(id).filter(hour => hour.levels.length).length, id).toBeGreaterThanOrEqual(6);
  });

  // Saved forecasts freeze the derived values: these fail when a change to the physics stops a day showing its weather.
  it('still show the weather each one names', () => {
    expect(most('alice-springs', h => h.mapLift.aglM)).toBeGreaterThan(3500);
    expect(most('mystic', h => h.mapLift.aglM)).toBeGreaterThan(1500);
    expect(view('mystic').clouds.some(cloud => cloud.cumulus)).toBe(false);
    expect(hours('roldanillo').some(h => h.overdeveloped)).toBe(true);
    expect(most('roldanillo', h => h.surface.capeJkg)).toBeGreaterThan(1000);
    expect(view('wanaka').clouds.some(cloud => cloud.cumulus)).toBe(true);
    expect(view('wanaka').barbs.some(barb => barb.speedKt >= 50)).toBe(true);
    expect(view('rangitikei').clouds.some(cloud => cloud.cumulus)).toBe(true);
    expect(fields('rangitikei').has('wg-inversion-strong')).toBe(true);
    expect(most('coronet', h => h.surface.windGustMps)).toBeGreaterThan(20);
    expect(most('annecy', h => h.mapLift.aglM)).toBeLessThan(200);
    expect(view('annecy').skyCoverSpans?.some(span => span.tier === 'ovc')).toBe(true);
    expect(most('point-mountain', h => h.mapLift.aglM)).toBeLessThan(300);
    expect(fields('point-mountain').has('wg-inversion-weak')).toBe(true);
  });
});
