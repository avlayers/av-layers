import { describe, expect, it } from 'vitest';
import { loadRealDay, REAL_DAYS } from './fixtures/real.ts';
import { SCENARIOS } from './fixtures/scenarios.ts';
import { scenarioForecast } from './fixtures/sounding.ts';
import type { PublishedForecastHour, SiteForecast } from './internal-meteo.ts';
import { renderSounding } from './sounding.ts';
import { renderWindgramSvg } from './windgram-chart.ts';
import { classifyConvectiveCloudRegime, convectiveCloudBaseM } from './windgram-clouds.ts';
import { buildWindgramView } from './windgram-view.ts';

const baseSite = scenarioForecast(SCENARIOS[0]!);
const baseHour = baseSite.hours[14]!;

function withHourOverrides(overrides: Partial<PublishedForecastHour>): PublishedForecastHour {
  return {
    ...baseHour,
    ...overrides,
    surface: { ...baseHour.surface, ...overrides.surface },
    mapLift: overrides.mapLift ?? baseHour.mapLift,
  };
}

function forecastWithAfternoon(hour: PublishedForecastHour): SiteForecast {
  const hours = baseSite.hours.map((h, i) => (i === 14 ? hour : { ...h, thermalVelocityMps: 0, cloudCapped: false, overdeveloped: false }));
  return { ...baseSite, hours };
}

function drawSounding(hours: readonly PublishedForecastHour[], index: number): string {
  return renderSounding({
    hours,
    index,
    width: 360,
    height: 300,
    system: 'metric',
    southern: false,
    theme: 'paper',
    daylight: null,
    label: 'Sat 14:00',
  }).svg;
}

describe('convective cloud regime and base alignment', () => {
  it('keeps a dry high-desert column blue when only mixedLayerLclM is below thermalTopM', () => {
    const desertHour = withHourOverrides({
      thermalVelocityMps: 3.4,
      thermalTopM: 6700,
      nativeUsableLiftTopM: 6500,
      mapLift: { ...baseHour.mapLift, mslM: 6500, aglM: 5200 },
      surfaceLclM: 7281,
      effectiveCloudLimitM: 7281,
      mixedLayerLclM: 5412,
      cuPotentialM: -581,
      cloudCapped: false,
      overdeveloped: false,
      surface: { ...baseHour.surface, cloudCoverTotalPercent: 0, cloudCoverLowPercent: 0 },
    });

    expect(classifyConvectiveCloudRegime(desertHour)).toBe('none');
    expect(convectiveCloudBaseM(desertHour)).toBeNull();

    const site = forecastWithAfternoon(desertHour);
    const timeZone = site.site.timeZone;
    const dateKey = desertHour.validAt.slice(0, 10);
    const view = buildWindgramView(site, {
      unitSystem: 'metric',
      timeZone,
      heightRange: 'soaring',
      hours: { timeZone, dateKey },
    });
    expect(view.clouds.some(c => c.cumulus)).toBe(false);

    const windgramSvg = renderWindgramSvg(view);
    expect(windgramSvg).not.toContain('data-cumulus="cu"');
    expect(windgramSvg).not.toContain('data-cumulus="od"');

    const soundingSvg = drawSounding(site.hours, 14);
    expect(soundingSvg).not.toContain('wg-cloud-symbol');
    expect(soundingSvg).not.toContain('Cloud base');
  });

  it('prevents spurious clear-sky Cu above dry thermal tops in the saved Alice Springs snapshot', async () => {
    const aliceDay = REAL_DAYS.find(d => d.id === 'alice-springs')!;
    const forecast = await loadRealDay(aliceDay);
    const timeZone = forecast.site.timeZone;
    const view = buildWindgramView(forecast, {
      unitSystem: 'metric',
      timeZone,
      heightRange: 'soaring',
      hours: { timeZone, dateKey: aliceDay.date },
    });

    // 04:00Z has thermalTopM = 4456, surfaceLclM = 4515, mixedLayerLclM = 4360, cloudCapped = false, overdeveloped = false.
    const dryIdx = view.sourceHours.findIndex(h => h.validAt === '2026-12-10T04:00:00.000Z');
    expect(dryIdx).toBeGreaterThan(-1);
    const dryHour = view.sourceHours[dryIdx]!;
    expect(dryHour.thermalTopM).toBe(4456);
    expect(dryHour.surfaceLclM).toBe(4515);
    expect(dryHour.mixedLayerLclM).toBe(4360);
    expect(classifyConvectiveCloudRegime(dryHour)).toBe('none');
    expect(convectiveCloudBaseM(dryHour)).toBeNull();
    expect(drawSounding(view.sourceHours, dryIdx)).not.toContain('wg-cloud-symbol');

    // No hour in the Alice Springs day draws a fair-weather Cu cloud base above its dry thermal top.
    for (const h of view.sourceHours) {
      const regime = classifyConvectiveCloudRegime(h);
      const baseM = convectiveCloudBaseM(h, regime);
      if (regime === 'cu' && baseM !== null && h.thermalTopM !== null) {
        expect(baseM).toBeLessThanOrEqual(h.thermalTopM + 25);
      }
    }

    // Genuine cloud-capped hours (05:00Z–07:00Z) retain their Cu base at surfaceLclM.
    const cappedHour = view.sourceHours.find(h => h.validAt === '2026-12-10T05:00:00.000Z')!;
    expect(classifyConvectiveCloudRegime(cappedHour)).toBe('cu');
    expect(convectiveCloudBaseM(cappedHour)).toBe(cappedHour.surfaceLclM);
  });

  it('preserves fair-weather Cu at surfaceLclM and OD spreadout at mixedLayerLclM', () => {
    const cuHour = withHourOverrides({
      thermalVelocityMps: 2.2,
      thermalTopM: 2600,
      nativeUsableLiftTopM: 1824,
      mapLift: { ...baseHour.mapLift, mslM: 1824, aglM: 1324 },
      surfaceLclM: 1824,
      effectiveCloudLimitM: 1824,
      mixedLayerLclM: 1740,
      cuPotentialM: 776,
      cloudCapped: true,
      overdeveloped: false,
    });

    expect(classifyConvectiveCloudRegime(cuHour)).toBe('cu');
    expect(convectiveCloudBaseM(cuHour)).toBe(1824);

    const cuSite = forecastWithAfternoon(cuHour);
    const cuView = buildWindgramView(cuSite, {
      unitSystem: 'metric',
      timeZone: cuSite.site.timeZone,
      heightRange: 'soaring',
      hours: { timeZone: cuSite.site.timeZone, dateKey: cuHour.validAt.slice(0, 10) },
    });
    expect(renderWindgramSvg(cuView)).toContain('data-cumulus="cu"');
    const cuSoundingSvg = drawSounding(cuSite.hours, 14);
    expect(cuSoundingSvg).toContain('wg-cloud-cu');
    expect(cuSoundingSvg).toContain('Cloud base');

    const odHour = withHourOverrides({
      thermalVelocityMps: 2.5,
      thermalTopM: 3400,
      nativeUsableLiftTopM: 2450,
      mapLift: { ...baseHour.mapLift, mslM: 2450, aglM: 1950 },
      surfaceLclM: 2900,
      effectiveCloudLimitM: 2900,
      mixedLayerLclM: 2450,
      cloudCapped: true,
      overdeveloped: true,
    });

    expect(classifyConvectiveCloudRegime(odHour)).toBe('od');
    expect(convectiveCloudBaseM(odHour)).toBe(2450);

    // OD still classifies and places at mixedLayerLclM even when surfaceLclM / effectiveCloudLimitM are absent.
    const odMixedOnly = withHourOverrides({
      thermalVelocityMps: 2.5,
      thermalTopM: 3400,
      surfaceLclM: null,
      effectiveCloudLimitM: null,
      mixedLayerLclM: 2450,
      overdeveloped: true,
    });
    expect(classifyConvectiveCloudRegime(odMixedOnly)).toBe('od');
    expect(convectiveCloudBaseM(odMixedOnly)).toBe(2450);

    const odSite = forecastWithAfternoon(odHour);
    const odView = buildWindgramView(odSite, {
      unitSystem: 'metric',
      timeZone: odSite.site.timeZone,
      heightRange: 'soaring',
      hours: { timeZone: odSite.site.timeZone, dateKey: odHour.validAt.slice(0, 10) },
    });
    expect(renderWindgramSvg(odView)).toContain('data-cumulus="od"');
    expect(drawSounding(odSite.hours, 14)).toContain('wg-cloud-od');
  });
});
