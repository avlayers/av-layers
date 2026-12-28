import { SUPPORT_CUMULUS } from '@av/contracts/layers';
import { describe, expect, it } from 'vitest';
import {
  classifySky,
  classifySlotSky,
  hasWarmMeltingLayerAloft,
  HIGH_LOW_MAX_PERCENT,
  isProfileHighCloudOnly,
  RAIN_MIN_MM,
  SKY_LABELS,
  skySymbolMarkup,
  skySymbolShapes,
  type Sky,
  type SkyProfileLevel,
  type SkySampleInput,
} from './sky.ts';
import { HIGH_ONLY_LOW_CLOUD_PERCENT } from './windgram-clouds.ts';

const sample = (overrides: Partial<SkySampleInput> = {}): SkySampleInput => ({
  storm: false,
  rainMmHr: 0,
  tempC: 15,
  dewPointC: 6,
  totalCover: 0,
  ...overrides,
});

const lvl = (pressureHpa: number, heightM: number, temperatureC: number, dewPointC: number): SkyProfileLevel => ({
  pressureHpa,
  heightM,
  temperatureC,
  dewPointC,
});

describe('sky taxonomy and vector symbols', () => {
  it('classifies all 6 dry-sky tiers, high-cirrus decks, and low/OD floor', () => {
    expect(RAIN_MIN_MM).toBe(0.1);
    expect(classifySky(sample({ totalCover: 0 }))).toBe('clear');
    expect(classifySky(sample({ totalCover: 11.9 }))).toBe('clear');
    expect(classifySky(sample({ totalCover: 12 }))).toBe('fair');
    expect(classifySky(sample({ totalCover: 20, lowOrOd: true }))).toBe('partly');
    expect(classifySky(sample({ totalCover: 34.9 }))).toBe('fair');
    expect(classifySky(sample({ totalCover: 35 }))).toBe('partly');
    expect(classifySky(sample({ totalCover: 64.9 }))).toBe('partly');
    expect(classifySky(sample({ totalCover: 65 }))).toBe('broken');
    expect(classifySky(sample({ totalCover: 84.9 }))).toBe('broken');
    expect(classifySky(sample({ totalCover: 85 }))).toBe('overcast');
    expect(classifySky(sample({ totalCover: 100 }))).toBe('overcast');

    expect(classifySky(sample({ totalCover: 80, highCover: 80, lowCover: 5, midCover: 10 }))).toBe('high');
    expect(classifySky(sample({ totalCover: 80, highCloudOnly: true }))).toBe('high');
    expect(classifySky(sample({ totalCover: 80, highCover: 80, lowCover: 5, midCover: 10, highCloudOnly: false }))).toBe('broken');
    expect(classifySky(sample({ totalCover: 90, highCover: 90, lowCover: 0, midCover: 0, highCloudOnly: false }))).toBe('overcast');
    expect(classifySky(sample({ totalCover: 80, highCover: 80, lowCover: 26, midCover: 0 }))).toBe('broken');
    expect(classifySky(sample({ totalCover: 90, highCover: 90, lowCover: 0, midCover: 35 }))).toBe('overcast');
    expect(classifySky(sample({ totalCover: 80, highCloudOnly: true, lowOrOd: true }))).toBe('broken');
    expect(HIGH_LOW_MAX_PERCENT).toBe(25);
    expect(HIGH_ONLY_LOW_CLOUD_PERCENT).toBe(HIGH_LOW_MAX_PERCENT);
  });

  it('evaluates mixed-phase ice saturation, full mid-band height, 400 hPa high-terrain reach, Cu support, and NaN safety in isProfileHighCloudOnly', () => {
    // 3,000 m MSL mountain launch on a 400 hPa-capped grid (top 7,100 m MSL = 4,100 m AGL, p = 400 <= 450) with dry air -> true.
    const dryMountain = [
      lvl(690, 3150, 8, -12),
      lvl(580, 4500, -2, -22),
      lvl(480, 5850, -13, -33),
      lvl(400, 7100, -24, -44),
    ];
    expect(isProfileHighCloudOnly({ totalCover: 75, lowCover: 5, modelTerrainM: 3000, surfacePressureHpa: 700, levels: dryMountain })).toBe(true);
    // Convective Cumulus flag blocks high-only cirrus and propagates through classifySky().
    const cuHighCloudOnly = isProfileHighCloudOnly({
      totalCover: 75,
      lowCover: 5,
      midCover: 0,
      highCover: 75,
      cloudSupport: SUPPORT_CUMULUS,
      modelTerrainM: 3000,
      levels: dryMountain,
    });
    expect(cuHighCloudOnly).toBe(false);
    expect(classifySky(sample({ totalCover: 75, lowCover: 5, midCover: 0, highCover: 75, highCloudOnly: cuHighCloudOnly }))).toBe('broken');

    // Cold (-25 °C, Td -27.8 °C) ice-saturated altostratus (liquid RH ~77%, mixed-phase ice RH ~99%) -> false -> 'overcast'.
    const iceAltostratus = [
      lvl(900, 950, 12, -5),
      lvl(750, 2500, 1, -15),
      lvl(550, 4850, -25, -27.8),
      lvl(400, 7150, -34, -48),
    ];
    const iceHighCloudOnly = isProfileHighCloudOnly({ totalCover: 85, lowCover: 0, highCover: 85, modelTerrainM: 400, levels: iceAltostratus });
    expect(iceHighCloudOnly).toBe(false);
    expect(classifySky(sample({ totalCover: 85, lowCover: 0, highCover: 85, highCloudOnly: iceHighCloudOnly }))).toBe('overcast');

    // Saturated altostratus at 6.1 km AGL (440 hPa, above 5.5 km AGL) -> false; saturated cirrus at 300 hPa (< 360 hPa) -> true.
    const upperMidDeck = [
      lvl(920, 800, 15, -2),
      lvl(750, 2500, 4, -14),
      lvl(550, 4850, -11, -28),
      lvl(440, 6500, -21, -22),
    ];
    expect(isProfileHighCloudOnly({ totalCover: 85, lowCover: 0, modelTerrainM: 400, levels: upperMidDeck })).toBe(false);
    const highCirrus300 = [
      lvl(920, 800, 15, -2),
      lvl(750, 2500, 4, -14),
      lvl(500, 5600, -15, -32),
      lvl(300, 9200, -42, -43),
    ];
    expect(isProfileHighCloudOnly({ totalCover: 85, lowCover: 0, modelTerrainM: 400, levels: highCirrus300 })).toBe(true);

    // Hostile NaN levels never count as dry checked samples.
    const nanLevels = [lvl(900, 900, NaN, NaN), lvl(700, 3000, NaN, NaN), lvl(500, 5500, NaN, NaN), lvl(400, 7100, -22, -40)];
    expect(isProfileHighCloudOnly({ totalCover: 80, lowCover: 0, modelTerrainM: 400, levels: nanLevels })).toBe(false);
  });

  it('distinguishes stratiform drizzle/rain from showers across clearing (<10%) and convective broken (65–74%) cover', () => {
    expect(classifySky(sample({ rainMmHr: 0.2, totalCover: 90 }))).toBe('drizzle');
    expect(classifySky(sample({ rainMmHr: 0.2, totalCover: 5 }))).toBe('light-showers');
    expect(classifySky(sample({ rainMmHr: 0.2, totalCover: 45 }))).toBe('light-showers');
    expect(classifySky(sample({ rainMmHr: 1.2, totalCover: 85 }))).toBe('rain');
    expect(classifySky(sample({ rainMmHr: 1.2, totalCover: 50 }))).toBe('showers');
    // 70% BKN cover: stable frontal rain stays 'rain'; convective showers render 'showers'.
    expect(classifySky(sample({ rainMmHr: 1.2, totalCover: 70, showery: false }))).toBe('rain');
    expect(classifySky(sample({ rainMmHr: 1.2, totalCover: 70, showery: true }))).toBe('showers');
    expect(classifySky(sample({ rainMmHr: 2.5, totalCover: 40 }))).toBe('heavy');
  });

  it('resolves altitude pressure wet-bulb snow, +0.8 °C heavy wet snow, desert virga rain, and warm-nose freezing rain', () => {
    expect(classifySky(sample({ rainMmHr: 0.3, tempC: -2, dewPointC: -3, totalCover: 45 }))).toBe('light-snow');
    expect(classifySky(sample({ rainMmHr: 0.8, tempC: -2, dewPointC: -3, totalCover: 45 }))).toBe('snow-showers');
    expect(classifySky(sample({ rainMmHr: 1.5, tempC: -2, dewPointC: -3, totalCover: 90 }))).toBe('snow');
    expect(classifySky(sample({ rainMmHr: 3.0, tempC: 0.8, dewPointC: 0.6, totalCover: 95 }))).toBe('heavy-snow');

    // 3,000 m MSL (700 hPa) dry-air evaporative snow at +6.5 °C, Td = -10 °C; low-altitude +8 °C desert virga stays rain.
    expect(classifySky(sample({ rainMmHr: 1.2, tempC: 6.5, dewPointC: -10, surfacePressureHpa: 700, totalCover: 90 }))).toBe('snow');
    expect(classifySky(sample({ rainMmHr: 0.5, tempC: 8.0, dewPointC: -40, surfacePressureHpa: 1013, totalCover: 90 }))).toBe('rain');

    // Warm melting layer aloft over sub-freezing surface routes freezing rain / ice pellets to 'sleet'.
    const warmNose = [lvl(920, 750, -1.5, -2), lvl(820, 1750, 2.4, 2.0), lvl(700, 3000, -4, -5)];
    expect(hasWarmMeltingLayerAloft(warmNose)).toBe(true);
    // Unsorted (top-down) levels detect the same warm melting layer.
    expect(hasWarmMeltingLayerAloft([...warmNose].reverse())).toBe(true);
    expect(classifySky(sample({ rainMmHr: 1.0, tempC: -2.5, dewPointC: -3, warmLayerAloft: true, totalCover: 95 }))).toBe('sleet');

    // Shallow freezing-rain cold pool: 2 m -3 °C over terrain 500 m with lowest aloft level at 900 m +2 °C.
    const shallowWarmNose = [lvl(910, 900, 2.0, 1.5), lvl(800, 2000, -3.0, -4.0)];
    expect(hasWarmMeltingLayerAloft(shallowWarmNose)).toBe(false);
    expect(hasWarmMeltingLayerAloft(shallowWarmNose, -3.0, 500)).toBe(true);
    expect(hasWarmMeltingLayerAloft(shallowWarmNose, -3.0)).toBe(true);
    expect(hasWarmMeltingLayerAloft(shallowWarmNose, -3.0, null)).toBe(true);
    expect(classifySky(sample({
      rainMmHr: 1.5,
      tempC: -3.0,
      dewPointC: -3.5,
      warmLayerAloft: hasWarmMeltingLayerAloft(shallowWarmNose, -3.0, 500),
      totalCover: 95,
    }))).toBe('sleet');

    // Sub-terrain extrapolated levels (z <= modelTerrainM) are skipped for both cold floor and warm nose.
    expect(hasWarmMeltingLayerAloft([lvl(1000, 200, -3.0, -4.0), lvl(900, 900, 2.0, 1.5)], 5.0, 500)).toBe(false);
    expect(hasWarmMeltingLayerAloft([lvl(1000, 200, 3.0, 2.5), lvl(900, 900, -4.0, -5.0)], -3.0, 500)).toBe(false);

    expect(classifySky(sample({ rainMmHr: 1.2, tempC: 2.5, dewPointC: -4, totalCover: 90 }))).toBe('snow');
    expect(classifySky(sample({ rainMmHr: 1.2, tempC: 2.0, dewPointC: 0.5, totalCover: 90 }))).toBe('sleet');
    expect(classifySky(sample({ rainMmHr: 1.2, tempC: 3.5, dewPointC: 3.0, totalCover: 90 }))).toBe('rain');
  });

  it('reserves Dry lightning for confirmed dryLightning=true and keeps wet neighbourhood storms as Thunderstorm', () => {
    expect(SKY_LABELS['dry-storm']).toBe('Dry lightning');
    expect(classifySky(sample({ storm: true, dryLightning: true, rainMmHr: 0, totalCover: 40 }))).toBe('dry-storm');
    expect(classifySky(sample({ storm: true, dryLightning: true, rainMmHr: 0.2, totalCover: 85 }))).toBe('dry-storm');
    // Level 2/3 neighbourhood wet storm with 0 single-cell rain stays 'storm', never 'dry-storm'.
    expect(classifySky(sample({ storm: true, dryLightning: false, rainMmHr: 0, totalCover: 40 }))).toBe('storm');
    expect(classifySky(sample({ storm: true, dryLightning: true, rainMmHr: null, totalCover: 40 }))).toBe('storm');
    expect(classifySky(sample({ storm: true, rainMmHr: 0.8, totalCover: 45 }))).toBe('thunder-showers');
    expect(classifySky(sample({ storm: true, rainMmHr: 0.8, totalCover: 85 }))).toBe('storm');
  });

  it('aggregates multi-hour Meteogram slots with mass-weighted phase, rain-bar honesty, stratus blocking, and NaN safety', () => {
    expect(classifySlotSky([])).toBeNull();
    expect(classifySlotSky([sample({ storm: true, dryLightning: true, rainMmHr: 0 }), sample({ rainMmHr: 0, totalCover: 30 })])).toBe('dry-storm');
    // Dry lightning followed by 2 mm/h rain in the same slot never renders a 0-drop dry-storm icon over a rain bar.
    expect(classifySlotSky([sample({ storm: true, dryLightning: true, rainMmHr: 0, totalCover: 90 }), sample({ rainMmHr: 2.0, totalCover: 85 })])).toBe('storm');
    expect(classifySlotSky([sample({ storm: true, dryLightning: true, rainMmHr: 0, totalCover: 20 }), sample({ rainMmHr: 1.0, totalCover: 45 })])).toBe('thunder-showers');
    // 1h afternoon storm in an otherwise sunny 3h slot renders thundershowers.
    expect(classifySlotSky([
      sample({ storm: true, rainMmHr: 1.0, totalCover: 80 }),
      sample({ rainMmHr: 0, totalCover: 20 }),
      sample({ rainMmHr: 0, totalCover: 20 }),
    ])).toBe('thunder-showers');

    // 5 hours of 5 mm/h warm downpour + 1 hour of 0.1 mm/h tail snow flurry keeps 'heavy' warning severity.
    expect(classifySlotSky([
      ...Array.from({ length: 5 }, () => sample({ rainMmHr: 5.0, tempC: 8, dewPointC: 7, totalCover: 95 })),
      sample({ rainMmHr: 0.1, tempC: -1, dewPointC: -2, totalCover: 90 }),
    ])).toBe('heavy');

    // Heavy or accumulated rain bypasses the 1/3 wet-hour gate (1/6 and 3/12 slots) while light brief sprinkles stay dry.
    expect(classifySlotSky([
      sample({ rainMmHr: 6.0, tempC: 14, dewPointC: 12, totalCover: 90 }),
      ...Array.from({ length: 5 }, () => sample({ rainMmHr: 0, totalCover: 25 })),
    ])).toBe('heavy');
    expect(classifySlotSky([
      sample({ rainMmHr: 1.2, tempC: 14, dewPointC: 12, totalCover: 80 }),
      ...Array.from({ length: 5 }, () => sample({ rainMmHr: 0, totalCover: 25 })),
    ])).toBe('showers');
    expect(classifySlotSky([
      ...Array.from({ length: 3 }, () => sample({ rainMmHr: 5.0, tempC: 14, dewPointC: 12, totalCover: 90 })),
      ...Array.from({ length: 9 }, () => sample({ rainMmHr: 0, totalCover: 25 })),
    ])).toBe('heavy');
    expect(classifySlotSky([
      ...Array.from({ length: 3 }, () => sample({ rainMmHr: 0.6, tempC: 14, dewPointC: 12, totalCover: 80 })),
      ...Array.from({ length: 9 }, () => sample({ rainMmHr: 0, totalCover: 25 })),
    ])).toBe('showers');
    expect(classifySlotSky([
      sample({ rainMmHr: 0.2, tempC: 14, dewPointC: 12, totalCover: 40 }),
      ...Array.from({ length: 5 }, () => sample({ rainMmHr: 0, totalCover: 5 })),
    ])).toBe('clear');

    // 1h high cirrus + 1h 100% low/mid overcast never claims sunny 'high' for the combined slot.
    expect(classifySlotSky([
      sample({ totalCover: 80, highCloudOnly: true }),
      sample({ totalCover: 100, lowCover: 95, highCloudOnly: false }),
    ])).toBe('overcast');

    // Hostile NaN inputs degrade safely to 'unknown' / 'storm'.
    expect(classifySlotSky([sample({ rainMmHr: Number.NaN, totalCover: 20 })])).toBe('unknown');
    expect(classifySlotSky([sample({ storm: true, dryLightning: true, rainMmHr: Number.NaN, totalCover: 20 })])).toBe('storm');
  });

  it('emits CSS-themed day and night vector shapes and markup for all 20 Sky states', () => {
    const allSkies = Object.keys(SKY_LABELS) as Sky[];
    expect(allSkies).toHaveLength(20);
    for (const sky of allSkies) {
      for (const night of [false, true]) {
        const shapes = skySymbolShapes(sky, night);
        const markup = skySymbolMarkup(sky, night);
        expect(shapes.length).toBeGreaterThan(0);
        expect(markup).toMatch(/^<(?:g|path|circle)\b/);
        expect(markup).toContain('var(--sky-');
      }
    }
  });
});
