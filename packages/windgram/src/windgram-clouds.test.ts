import { describe, expect, it } from 'vitest';
import { pointCardValues } from '@av/client';
import { SCENARIOS } from '../../air/test/scenarios.ts';
import { scenarioForecast } from '../../air/test/scenario.ts';
import { REAL_DAYS } from '../../air/test/skies.ts';
import { frameOf, recorded } from '~tests/windgram-harness.ts';
import type { PublishedForecastHour } from './internal-meteo.ts';
import { analyzeHourCloudLayers, classifyConvectiveCloudRegime, convectiveCloudBaseM, hourPilotCeiling, skyCoverageCode } from './windgram-clouds.ts';
import { hourSampling } from './windgram-sampling.ts';

const baseHour = scenarioForecast(SCENARIOS[0]!).hours[14]!;
const afternoon = (over: Partial<PublishedForecastHour>): PublishedForecastHour => ({ ...baseHour, ...over });
const layersOf = (hour: PublishedForecastHour) => analyzeHourCloudLayers(hour, hourSampling(hour)).layers;
const convective = (hour: PublishedForecastHour) => layersOf(hour).find(layer => layer.kind !== 'stratiform');

describe('convective cloud regime and base', () => {
  it('keeps a dry high-desert column blue when only mixedLayerLclM is below thermalTopM', () => {
    const desert = afternoon({
      thermalVelocityMps: 3.4, thermalTopM: 6700, mapLift: { ...baseHour.mapLift, mslM: 6500, aglM: 5200 },
      surfaceLclM: 7281, effectiveCloudLimitM: 7281, mixedLayerLclM: 5412, cuPotentialM: -581, cloudCapped: false, overdeveloped: false,
      surface: { ...baseHour.surface, cloudCoverTotalPercent: 0, cloudCoverLowPercent: 0 },
    });
    expect(classifyConvectiveCloudRegime(desert)).toBe('none');
    expect(convectiveCloudBaseM(desert)).toBeNull();
    expect(convective(desert)).toBeUndefined();
  });

  it('prevents spurious clear-sky Cu above dry thermal tops on the recorded Alice Springs day', () => {
    const { hours } = recorded('alice-springs').forecast, at = (validAt: string) => hours.find(hour => hour.validAt === validAt)!;
    const dry = at('2026-12-10T04:00:00.000Z'), capped = at('2026-12-10T05:00:00.000Z');
    expect([dry.thermalTopM, dry.surfaceLclM, dry.mixedLayerLclM]).toEqual([4456, 4515, 4360]);
    expect(convectiveCloudBaseM(dry)).toBeNull();
    for (const hour of hours) {
      const base = classifyConvectiveCloudRegime(hour) === 'cu' ? convectiveCloudBaseM(hour) : null;
      if (base !== null && hour.thermalTopM !== null) expect(base).toBeLessThanOrEqual(hour.thermalTopM + 25);
    }
    expect(classifyConvectiveCloudRegime(capped)).toBe('cu');
    expect(convectiveCloudBaseM(capped)).toBe(capped.surfaceLclM);
  });

  it('puts fair-weather Cu at surfaceLclM and OD spreadout at mixedLayerLclM', () => {
    const cu = afternoon({ thermalVelocityMps: 2.2, thermalTopM: 2600, surfaceLclM: 1824, effectiveCloudLimitM: 1824, mixedLayerLclM: 1740, cloudCapped: true, overdeveloped: false });
    expect([classifyConvectiveCloudRegime(cu), convectiveCloudBaseM(cu)]).toEqual(['cu', 1824]);
    const od = afternoon({ thermalVelocityMps: 2.5, thermalTopM: 3400, surfaceLclM: 2900, effectiveCloudLimitM: 2900, mixedLayerLclM: 2450, cloudCapped: true, overdeveloped: true });
    // The mixed-layer LCL alone still classifies and places it.
    for (const hour of [od, { ...od, surfaceLclM: null, effectiveCloudLimitM: null }]) {
      expect([classifyConvectiveCloudRegime(hour), convectiveCloudBaseM(hour)]).toEqual(['od', 2450]);
    }
  });
});

describe('pilot ceiling (#553)', () => {
  it('is the point card\'s height and cloud base on every recorded hour', () => {
    let capped = 0, belowLcl = 0;
    for (const hour of REAL_DAYS.flatMap(({ id }) => recorded(id).forecast.hours)) {
      if (hour.mapLift.mslM === null) continue;
      const card = pointCardValues(frameOf(hour)), ceiling = hourPilotCeiling(hour);
      expect(ceiling?.m ?? null).toBe(card.liftMslM);
      if (card.cloudBase) { capped++; expect(ceiling!.m).toBe(hour.surfaceLclM); }
      // Fine map lift that ends below the cloud base of a capped column stays the ceiling.
      else if (hour.cloudCapped && hour.surfaceLclM !== null && hour.mapLift.mslM < hour.surfaceLclM - 2) { belowLcl++; expect(ceiling!.m).toBe(hour.mapLift.mslM); }
    }
    expect(capped).toBeGreaterThanOrEqual(20);
    expect(belowLcl).toBeGreaterThanOrEqual(2);
  });

  it('holds lift under surfaceLclM on an OD hour, and leaves a blue column on fine terrain above it alone', () => {
    const od = afternoon({ thermalVelocityMps: 2.4, thermalTopM: 3800, mapLift: { ...baseHour.mapLift, mslM: 3000, aglM: 2000 },
      surfaceLclM: 2600, effectiveCloudLimitM: 2600, mixedLayerLclM: 2300, cuPotentialM: 1200, cloudCapped: true, overdeveloped: true });
    const blue = afternoon({ fineTerrainM: 1200, modelTerrainM: 800, thermalVelocityMps: 2, thermalTopM: 2100, mapLift: { ...baseHour.mapLift, mslM: 2450, aglM: 1250 },
      surfaceLclM: 2300, effectiveCloudLimitM: 2300, mixedLayerLclM: 2400, cuPotentialM: -200, cloudCapped: false, overdeveloped: false });
    for (const [hour, m, cloudBase] of [[od, 2600, true], [blue, 2450, false]] as const) {
      expect(hourPilotCeiling(hour)).toMatchObject({ m, cloudBase });
      expect(pointCardValues(frameOf(hour))).toMatchObject({ liftMslM: m, cloudBase });
    }
  });
});

describe('cloud layers', () => {
  const humid = (heights: readonly number[], rh: number) => ({ ...hourSampling(baseHour), cloudHumidityPercent: heights.map(altitudeM => ({ altitudeM, value: rh })) });
  const still = afternoon({ thermalVelocityMps: 0, cloudCapped: false, overdeveloped: false });

  it('names sky cover by its code', () => {
    expect([0, 5, 18, 40, 72, 95].map(skyCoverageCode)).toEqual(['CLR', 'CLR', 'FEW', 'SCT', 'BKN', 'OVC']);
  });

  it.each([[null, []], [5, []], [90, [90]]])('takes the cover of a humid layer from low cover of %s', (low, covers) => {
    for (const rh of [93, 94]) for (const total of [69, 70]) {
      const hour = { ...still, surface: { ...still.surface, cloudCoverLowPercent: low, cloudCoverTotalPercent: total } };
      expect(analyzeHourCloudLayers(hour, humid([1700, 2000], rh)).layers.map(layer => layer.coverPercent)).toEqual(covers);
    }
  });

  it.each([[0, 95, 0], [95, 0, 95], [95, 65, 95]])('splits a humid column at both band tops for %i/%i/%i cover', (low, mid, high) => {
    const hour = { ...still, fineTerrainM: null, modelTerrainM: 0, levels: [],
      surface: { ...still.surface, cloudCoverLowPercent: low, cloudCoverMidPercent: mid, cloudCoverHighPercent: high } };
    const bands = [[1000, 2000, low], [2000, 6000, mid], [6000, 7000, high]];
    expect(analyzeHourCloudLayers(hour, humid([1000, 7000], 94)).layers.map(({ baseM, topM, coverPercent }) => [baseM, topM, coverPercent]))
      .toEqual(bands.filter(([, , cover]) => cover));
  });

  it('gives a parcel top at the LCL no depth, and keeps cumulus under a deck apart from it', () => {
    const flat = afternoon({ surfaceLclM: 1800, effectiveCloudLimitM: 1800, thermalTopM: 1800, cuPotentialM: 0, cloudCapped: true, overdeveloped: false,
      levels: baseHour.levels.map(level => ({ ...level, dewPointC: level.temperatureC === null ? null : level.temperatureC - 12 })) });
    expect(convective(flat)).toMatchObject({ depthM: 0, topM: 1800 });
    const layers = layersOf(scenarioForecast(SCENARIOS.find(({ id }) => id === 'cu-under-deck')!).hours[16]!);
    const cu = layers.find(({ kind }) => kind === 'cumulus')!, deck = layers.find(({ baseM }) => baseM > cu.topM)!;
    expect([cu.topM, deck.baseM].map(Math.round)).toEqual([2179, 2308]);
  });

  it('calls total cover without humidity unknown, never high cloud only', () => {
    const hour = { ...still, surface: { ...still.surface, cloudCoverTotalPercent: 80, cloudCoverLowPercent: null }, levels: still.levels.map(level => ({ ...level, dewPointC: null })) };
    expect(analyzeHourCloudLayers(hour, hourSampling(hour)).highCloudOnly).toBe(false);
  });
});
