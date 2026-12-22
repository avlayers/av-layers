import { describe, expect, it } from 'vitest';
import {
  classifySky,
  classifySlotSky,
  RAIN_MIN_MM,
  SKY_LABELS,
  skySymbolMarkup,
  skySymbolShapes,
  type Sky,
  type SkySampleInput,
} from './sky.ts';

const sample = (overrides: Partial<SkySampleInput> = {}): SkySampleInput => ({
  storm: false,
  rainMmHr: 0,
  tempC: 15,
  dewPointC: 6,
  totalCover: 0,
  ...overrides,
});

describe('sky taxonomy and vector symbols', () => {
  it('classifies all 6 dry-sky tiers and high-cirrus decks without masking low or overdeveloped cloud', () => {
    expect(RAIN_MIN_MM).toBe(0.1);
    expect(classifySky(sample({ totalCover: 0 }))).toBe('clear');
    expect(classifySky(sample({ totalCover: 11.9 }))).toBe('clear');
    expect(classifySky(sample({ totalCover: 12 }))).toBe('fair');
    expect(classifySky(sample({ totalCover: 34.9 }))).toBe('fair');
    expect(classifySky(sample({ totalCover: 35 }))).toBe('partly');
    expect(classifySky(sample({ totalCover: 64.9 }))).toBe('partly');
    expect(classifySky(sample({ totalCover: 65 }))).toBe('broken');
    expect(classifySky(sample({ totalCover: 84.9 }))).toBe('broken');
    expect(classifySky(sample({ totalCover: 85 }))).toBe('overcast');
    expect(classifySky(sample({ totalCover: 100 }))).toBe('overcast');

    // High cirrus only (model bands or profile confirmation) renders 'high' across 35..100% cover unless low/mid/OD is present.
    expect(classifySky(sample({ totalCover: 80, highCover: 80, lowCover: 5, midCover: 10 }))).toBe('high');
    expect(classifySky(sample({ totalCover: 80, highCloudOnly: true }))).toBe('high');
    expect(classifySky(sample({ totalCover: 80, highCover: 80, lowCover: 25, midCover: 0 }))).toBe('broken');
    expect(classifySky(sample({ totalCover: 90, highCover: 90, lowCover: 0, midCover: 35 }))).toBe('overcast');
    expect(classifySky(sample({ totalCover: 80, highCloudOnly: true, lowOrOd: true }))).toBe('broken');
  });

  it('distinguishes stratiform drizzle, rain and downpours from partial-cover showers', () => {
    expect(classifySky(sample({ rainMmHr: 0.2, totalCover: 90 }))).toBe('drizzle');
    expect(classifySky(sample({ rainMmHr: 0.2, totalCover: 45 }))).toBe('light-showers');
    expect(classifySky(sample({ rainMmHr: 1.2, totalCover: 85 }))).toBe('rain');
    expect(classifySky(sample({ rainMmHr: 1.2, totalCover: 50 }))).toBe('showers');
    expect(classifySky(sample({ rainMmHr: 2.5, totalCover: 40 }))).toBe('heavy');
    expect(classifySky(sample({ rainMmHr: 6.0, totalCover: 100 }))).toBe('heavy');
  });

  it('resolves snow, snow showers, heavy snow and wet-bulb evaporative sleet', () => {
    // Sub-freezing snow tiers
    expect(classifySky(sample({ rainMmHr: 0.4, tempC: -2, dewPointC: -3, totalCover: 90 }))).toBe('light-snow');
    expect(classifySky(sample({ rainMmHr: 0.8, tempC: -2, dewPointC: -3, totalCover: 45 }))).toBe('snow-showers');
    expect(classifySky(sample({ rainMmHr: 1.5, tempC: -2, dewPointC: -3, totalCover: 90 }))).toBe('snow');
    expect(classifySky(sample({ rainMmHr: 3.0, tempC: -2, dewPointC: -3, totalCover: 50 }))).toBe('heavy-snow');

    // Evaporative cooling: +2.5 °C dry air (Td = -4 °C) has negative wet-bulb -> snow; +2.0 °C humid air (Td = +0.5 °C) -> sleet; +3.5 °C saturated -> rain.
    expect(classifySky(sample({ rainMmHr: 1.2, tempC: 2.5, dewPointC: -4, totalCover: 90 }))).toBe('snow');
    expect(classifySky(sample({ rainMmHr: 1.2, tempC: 2.0, dewPointC: 0.5, totalCover: 90 }))).toBe('sleet');
    expect(classifySky(sample({ rainMmHr: 1.2, tempC: 3.5, dewPointC: 3.0, totalCover: 90 }))).toBe('rain');

    // Fallback when dewPointC is absent
    expect(classifySky(sample({ rainMmHr: 1.2, tempC: 1.0, dewPointC: null, totalCover: 90 }))).toBe('snow');
    expect(classifySky(sample({ rainMmHr: 1.2, tempC: 1.5, dewPointC: null, totalCover: 90 }))).toBe('sleet');
    expect(classifySky(sample({ rainMmHr: 1.2, tempC: 2.2, dewPointC: null, totalCover: 90 }))).toBe('rain');
  });

  it('distinguishes dry thunderstorms, partial-cover thundershowers, wet thunderstorms and missing checks', () => {
    expect(classifySky(sample({ storm: true, rainMmHr: 0, totalCover: 40 }))).toBe('dry-storm');
    expect(classifySky(sample({ storm: true, rainMmHr: 0.05, totalCover: 85 }))).toBe('dry-storm');
    // Missing precip-rate on a confirmed storm never falsely claims dry lightning.
    expect(classifySky(sample({ storm: true, rainMmHr: null, totalCover: 40 }))).toBe('storm');
    expect(classifySky(sample({ storm: true, rainMmHr: 0.8, totalCover: 45 }))).toBe('thunder-showers');
    expect(classifySky(sample({ storm: true, rainMmHr: 0.8, totalCover: 85 }))).toBe('storm');
    expect(classifySky(sample({ storm: true, rainMmHr: 3.2, totalCover: 45 }))).toBe('storm');

    expect(classifySky(sample({ rainMmHr: null, totalCover: 20 }))).toBe('unknown');
    expect(classifySky(sample({ rainMmHr: 0, totalCover: null }))).toBe('unknown');
    expect(classifySky(sample({ rainMmHr: 0, totalCover: 10, weatherUnknown: true }))).toBe('unknown');
  });

  it('aggregates multi-hour Meteogram slots faithfully across mixed phases, intermittent showers and storms', () => {
    expect(classifySlotSky([])).toBeNull();
    expect(classifySlotSky([null, null])).toBeNull();
    expect(classifySlotSky([sample({ storm: true, rainMmHr: 0 }), sample({ rainMmHr: 0, totalCover: 30 })])).toBe('dry-storm');
    expect(classifySlotSky([sample({ storm: true, rainMmHr: null }), null])).toBe('storm');
    expect(classifySlotSky([sample({ storm: true, rainMmHr: 0.6, totalCover: 45 }), sample({ totalCover: 35 })])).toBe('thunder-showers');

    // Intermittent 1-of-3 wet hours under broken cover reads as showers; mixed rain + snow hours read as sleet.
    expect(classifySlotSky([
      sample({ rainMmHr: 0.9, totalCover: 78 }),
      sample({ rainMmHr: 0, totalCover: 78 }),
      sample({ rainMmHr: 0, totalCover: 78 }),
    ])).toBe('showers');
    expect(classifySlotSky([
      sample({ rainMmHr: 1.0, tempC: -2, dewPointC: -3, totalCover: 90 }),
      sample({ rainMmHr: 1.0, tempC: 4, dewPointC: 3, totalCover: 90 }),
    ])).toBe('sleet');
    expect(classifySlotSky([
      sample({ totalCover: 80, highCloudOnly: true }),
      sample({ totalCover: 75, highCloudOnly: true }),
    ])).toBe('high');
  });

  it('emits valid day/night and light/dark vector shapes and markup for all 20 Sky states', () => {
    const allSkies = Object.keys(SKY_LABELS) as Sky[];
    expect(allSkies).toHaveLength(20);
    for (const sky of allSkies) {
      for (const night of [false, true]) {
        for (const dark of [false, true]) {
          const shapes = skySymbolShapes(sky, night, dark);
          const markup = skySymbolMarkup(sky, night, dark);
          expect(shapes.length).toBeGreaterThan(0);
          expect(markup).toMatch(/^<(?:g|path|circle)\b/);
        }
      }
      // Light vs dark surface palettes differ for dark-mode legibility.
      expect(skySymbolMarkup(sky, true, true)).not.toBe(skySymbolMarkup(sky, true, false));
    }
  });
});
