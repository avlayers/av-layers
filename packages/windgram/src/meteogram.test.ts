// @vitest-environment happy-dom
import type { PinnedBuild, PointFrame } from '@av/client';
import { SUPPORT_CUMULUS } from '@av/contracts/layers';
import { finishStarRating, rateStarColumn, stormBolt, type StarModel, type StarRatingInput } from '@av/soaring';
import { describe, expect, it } from 'vitest';
import { SCENARIOS } from '../../air/test/scenarios.ts';
import { scenarioForecast } from '../../air/test/scenario.ts';
import { REAL_DAYS } from '../../air/test/skies.ts';
import { forecastOf, frameOf, point, recorded } from '~tests/windgram-harness.ts';
import { fixtureProfileBuild } from '~tests/client-point-fixture.ts';
import { groundAir } from '@av/air';
import { createPointView } from './view.ts';
import type { PublishedForecastHour, SiteForecast } from './internal-meteo.ts';
import { localDateKey } from './internal-meteo.ts';
import { levelIndex, meteogramKeyMarkup, renderMeteogram, type MeteogramInput } from './meteogram.ts';
import { daylightForDate } from './windgram-time-axis.ts';
import { analyzeHourCloudLayers } from './windgram-clouds.ts';
import { hourSampling } from './windgram-sampling.ts';
import { precipIntervalDetail } from './windgram-format.ts';
import { HAZARD_CASES, starHour } from '~tests/hour-fixture';

const base = scenarioForecast(SCENARIOS[0]!);
const { timeZone } = base.site;
const day = localDateKey(base.hours[12]!.validAt, timeZone);
type Surface = Partial<PublishedForecastHour['surface']>;
/** The fixture day with `surface` overrides by local hour; `keep` picks the hours loaded. */
const forecast = (surface: (h: number) => Surface = () => ({}), keep: (h: number) => boolean = () => true): SiteForecast => ({
  ...base,
  hours: base.hours.flatMap((hour, h) => keep(h) ? [{ ...hour, surface: { ...hour.surface, ...surface(h) } }] : []),
});
type Cell = { status: string; value: number | null; support?: number };
/** A point frame with the given layer cells. */
const pointFrame = (layers: Record<string, Cell>) => ({ layers }) as unknown as PointFrame;
const valid = (value: number, support = 0): Cell => ({ status: 'valid', value, support });
/** The star cell a reason code comes with: night (0) rated, any other factor a hazard. */
const rated = (code: number): Record<string, Cell> => ({ 'star-rating': code ? { status: 'hazard', value: null } : valid(0) });
const build = { manifest: { model: 'gfs', buildId: 'b1', descriptors: { layers: {} } } } as unknown as PinnedBuild;
const draw = (fc: SiteForecast, extra: Partial<MeteogramInput> & { frames?: (h: number) => Record<string, Cell> } = {}) => {
  const index = new Map(base.hours.map((hour, h) => [hour.validAt, h]));
  const { frames = () => ({}), ...rest } = extra;
  return renderMeteogram({
    hours: fc.hours, axis: base.hours.map(hour => hour.validAt), days: [{ key: day, daylight: daylightForDate(base, day, timeZone) }], timeZone,
    width: 600, height: 320, system: 'metric', theme: 'paper',
    frame: validAt => pointFrame(frames(index.get(validAt)!)), build, southernHemisphere: false, idPrefix: 't', ...rest,
  });
};
const parse = (markup: string) => new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`, 'image/svg+xml').documentElement;
const parsed = new WeakMap<ReturnType<typeof draw>, Element>();
const svg = (drawn: ReturnType<typeof draw>) => parsed.get(drawn) ?? parsed.set(drawn, new DOMParser().parseFromString(drawn.svg, 'image/svg+xml').documentElement).get(drawn)!;
// A cloud shape's corners (curve ends for cumulus bumps and shoulders), its bounds, and its shade at the hour's centre.
const corners = (c: Element) => [...c.getAttribute('d')!.matchAll(/[MLAQ]([^MLAQZ]+)/g)].map(([, args]) => args!.trim().split(/[\s,]+/).map(Number).slice(-2) as [number, number]);
const box = (c: Element) => { const p = corners(c), xs = p.map(q => q[0]), ys = p.map(q => q[1]); return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }; };
const stops = (c: Element) => [...c.ownerDocument.getElementById(/#([^)]+)/.exec(c.getAttribute('style')!)![1]!)!.children].map(s => Number(s.getAttribute('stop-opacity')));
const shade = (c: Element) => stops(c)[1]!;
const cursorX = (drawn: ReturnType<typeof draw>, validAt: string) => Number(/M([\d.]+)/.exec(parse(drawn.cursor(validAt)).querySelector('.wg-mg-cursor')!.getAttribute('d')!)![1]);
const at = (h: number) => base.hours[h]!.validAt;
const GFS_TOPS = { lowTop: 642, midTop: 350 };
/** The forecast as a model with its own middle and high bands (`tops`) or without them (null) publishes it. */
const withTops = (fc: SiteForecast, tops: PublishedForecastHour['cloudBandTops'] = GFS_TOPS): SiteForecast => ({ ...fc, hours: fc.hours.map(hour => ({ ...hour, cloudBandTops: tops })) });

describe('levelIndex', () => {
  it('places the standard levels one step apart, continuous and rising beyond both ends', () => {
    expect(levelIndex(111)).toBeCloseTo(0, 6);
    expect(levelIndex(540)).toBeCloseTo(1, 6);
    expect(levelIndex(1457)).toBeCloseTo(4, 6);
    expect(levelIndex(13608)).toBeCloseTo(13, 6);
    for (const z of [540, 11784]) expect(levelIndex(z + 1e-6) - levelIndex(z - 1e-6)).toBeLessThan(1e-6);
    const heights = [-400, -1, 0, 111, 300, 540, 900, 3000, 9000, 13608, 16000];
    for (let i = 1; i < heights.length; i++) expect(levelIndex(heights[i]!)).toBeGreaterThan(levelIndex(heights[i - 1]!));
  });
  it('gives the lowest 1.5 km over a sea-level site more of a 6 km panel than a linear axis does', () => {
    expect((levelIndex(1500) - levelIndex(0)) / (levelIndex(6000) - levelIndex(0))).toBeGreaterThan(0.45);
  });
});

describe('Meteogram', () => {
  it('fills the model ground where it stands above the place, and marks the place on the height axis', () => {
    const terrain = (model: number | null, fine: number | null) => ({ ...base, hours: base.hours.map(h => ({ ...h, modelTerrainM: model, fineTerrainM: fine })) });
    const ground = (fc: SiteForecast) => svg(draw(fc)).querySelectorAll('.wg-mg-model-ground').length;
    const wedge = (fc: SiteForecast) => svg(draw(fc)).querySelectorAll('.wg-launch').length;
    expect(ground(terrain(450, 60))).toBe(1);
    expect(ground(terrain(450, 600))).toBe(0);
    expect(ground(terrain(null, 60))).toBe(0);
    expect(wedge(terrain(450, 60))).toBe(1);
    expect(wedge(terrain(450, null))).toBe(0);
  });
  it('spans the day midnight to midnight with the night shaded; hourAt finds the hour', () => {
    const fc = forecast(), drawn = draw(fc);
    const x = (h: number) => cursorX(drawn, at(h));
    expect(x(2) - x(1)).toBeCloseTo(x(13) - x(12), 5);
    expect(svg(drawn).querySelectorAll('.wg-mg-night').length).toBeGreaterThan(0);
    for (const h of [0, 3, 12, 23]) expect(drawn.hourAt(x(h))).toBe(at(h));
    expect(drawn.hourAt(0)).toBeNull();
  });

  it('keeps its axis while hours load: an hour not loaded is hatched and spans the same place', () => {
    const all = draw(forecast()), part = draw(forecast(() => ({}), h => h < 12));
    for (const h of [3, 12, 20]) expect(cursorX(part, at(h))).toBe(cursorX(all, at(h)));
    expect(svg(part).querySelectorAll('[fill^="url(#t-mg-hatch)"]').length).toBeGreaterThan(svg(all).querySelectorAll('[fill^="url(#t-mg-hatch)"]').length);
    expect(part.readout(at(15))).toMatch(/loading$/);
  });

  it('draws temperature as one curve, warm above freezing and cold below, with the day\'s high and low', () => {
    const drawn = svg(draw(forecast(h => ({ temperatureC: h < 6 ? -4 + h : 2 + h / 2 })))), paths = drawn.querySelectorAll('.wg-mg-temp');
    expect(paths).toHaveLength(2);
    expect(paths[0]!.getAttribute('d')).toBe(paths[1]!.getAttribute('d'));
    expect(paths[1]!.classList.contains('is-cold')).toBe(true);
    expect(drawn.querySelector('.wg-mg-freezing')).not.toBeNull();
    expect([...drawn.querySelectorAll('.wg-mg-high, .wg-mg-low')].map(t => t.textContent)).toEqual(['14°', '-4°']);
  });

  it('draws precipitation as the only bars, on its own axis', () => {
    const drawn = svg(draw(forecast(h => ({ precipitationMmHr: h === 10 ? 4 : h === 11 ? 0.05 : 0 }))));
    expect(drawn.querySelectorAll('.wg-mg-rain')).toHaveLength(1);
    expect([...drawn.querySelectorAll('.wg-mg-rain-label')].map(t => t.textContent)).toEqual(['4', 'mm/h']);
    expect(svg(draw(forecast(() => ({ precipitationMmHr: 0 })))).querySelector('.wg-mg-rain-label')).toBeNull();
  });

  it('keeps trace precipitation and a fractional gust legible in imperial units', () => {
    const fc = forecast(h => ({ precipitationMmHr: h === 13 ? 0.1143 : 0, windSpeedMps: 3, windGustMps: 6 }));
    const drawn = draw(fc, { system: 'imperial' });
    const cursor = parse(drawn.cursor(at(13)));
    expect(cursor.querySelector('.wg-mg-val-rain')?.textContent).toBe('<0.01 in/h');
    expect(cursor.querySelector('.wg-mg-val-wind')?.textContent).toContain('G14');
    expect(drawn.readout(at(13))).toContain('precipitation <0.01 in/h');
    expect(drawn.readout(at(13))).toContain('gusts 14 mph');
    expect(drawn.readout(at(12))).toContain('precipitation 0.00 in/h');
  });

  it('distinguishes missing checks from dry sky, preserving positive weather and legacy samples', () => {
    const missing = { status: 'missing', value: null };
    const sky = (surface: Surface, cells: Record<string, Cell>, extra: Partial<PublishedForecastHour> = {}) => {
      const fc = forecast(() => ({ cloudCoverTotalPercent: 5, precipitationMmHr: 0, ...surface }));
      const drawn = draw({ ...fc, hours: fc.hours.map(hour => ({ ...hour, ...extra })) }, { frames: () => cells });
      return [...new Set([...svg(drawn).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky')))];
    };
    const coldLevels = { levels: base.hours[0]!.levels.map(l => ({ ...l, temperatureC: -5, dewPointC: -6 })) };
    expect(sky({}, {})).toEqual(['clear']);
    expect(sky({}, { 'storm-level': missing })).toEqual(['unknown']);
    expect(sky({ precipitationMmHr: null }, {})).toEqual(['unknown']);
    expect(sky({ precipitationMmHr: null }, { 'precip-rate': missing })).toEqual(['unknown']);
    expect(sky({ precipitationMmHr: null }, { 'precip-rate': missing, 'storm-level': valid(2) })).toEqual(['storm']);
    expect(sky({ precipitationMmHr: 0.5, temperatureC: 8 }, { 'storm-level': missing })).toEqual(['showers']);
    expect(sky({ precipitationMmHr: 0.5, cloudCoverTotalPercent: 90, temperatureC: 8 }, { 'storm-level': missing })).toEqual(['rain']);
    expect(sky({ precipitationMmHr: 0.4, temperatureC: -1 }, { 'storm-level': missing }, coldLevels)).toEqual(['light-snow']);
    expect(sky({ precipitationMmHr: 1.5, cloudCoverTotalPercent: 90, temperatureC: -1 }, { 'storm-level': missing }, coldLevels)).toEqual(['snow']);
    // Readout keeps null/NaN precip unavailable on non-storm hours and never reports dry lightning without confirmed low rain.
    const nullPrecipDrawn = draw(forecast(() => ({ cloudCoverTotalPercent: 5, precipitationMmHr: null })));
    expect(nullPrecipDrawn.readout(at(13))).toContain('weather unavailable');
    const nanPrecipDrawn = draw(forecast(() => ({ cloudCoverTotalPercent: 5, precipitationMmHr: Number.NaN })));
    expect(nanPrecipDrawn.readout(at(13))).toContain('weather unavailable');
    const nullPrecipDryBolt = draw(forecast(() => ({ cloudCoverTotalPercent: 40, precipitationMmHr: null })), { frames: () => ({ 'storm-level': valid(1) }) });
    expect(nullPrecipDryBolt.readout(at(13))).toContain('thunderstorm');
    expect(nullPrecipDryBolt.readout(at(13))).not.toContain('dry lightning');
  });

  it('keeps grouped weather truthful when the anchor or a neighbouring hour is unloaded', () => {
    const grouped = (gap: number, storm: boolean) => {
      const fc = forecast(() => ({ cloudCoverTotalPercent: 5, precipitationMmHr: 0 }));
      const hours = fc.hours.map((hour, i) => i === gap ? { ...hour, unsampled: true } : hour);
      return svg(draw(fc, { hours, width: 320, frames: h => ({ 'storm-level': valid(storm && h === 13 ? 2 : 0) }) }));
    };
    expect(grouped(12, true).querySelectorAll('[data-sky="storm"]')).toHaveLength(1);
    expect(grouped(13, false).querySelectorAll('[data-sky="unknown"]')).toHaveLength(1);
    const partial = forecast(h => ({ cloudCoverTotalPercent: h === 13 ? null : 5, precipitationMmHr: 0 }));
    expect(svg(draw(partial, { width: 320, frames: () => ({ 'storm-level': valid(0) }) })).querySelectorAll('[data-sky="unknown"]')).toHaveLength(1);
  });

  it('marks a grouped dry slot with a missing check and keeps its known cloud reading', () => {
    const fc = forecast(() => ({ cloudCoverTotalPercent: 5, precipitationMmHr: 0 }));
    const drawn = draw(fc, { width: 320, frames: h => h === 13 ? { 'storm-level': { status: 'missing', value: null } } : { 'storm-level': valid(0) } });
    expect(svg(drawn).querySelectorAll('[data-sky="unknown"]')).toHaveLength(1);
    expect(drawn.readout(at(13))).toContain('cloud 5%');
    expect(drawn.readout(at(13))).toContain('weather unavailable');
  });

  it('picks a weather symbol per slot: cloud by its mean cover, rain once a third is wet or heavy/accumulated, snow when cold, thunder from the rating', () => {
    const skies = (surface: (h: number) => Surface, frames?: (h: number) => Record<string, Cell>, extra: Partial<PublishedForecastHour> = {}) => {
      const fc = forecast(surface);
      return [...svg(draw({ ...fc, hours: fc.hours.map(hour => ({ ...hour, ...extra })) }, frames ? { frames } : {})).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'));
    };
    const coldLevels = { levels: base.hours[0]!.levels.map(l => ({ ...l, temperatureC: -5, dewPointC: -6 })) };
    expect(skies(() => ({ cloudCoverTotalPercent: 5, precipitationMmHr: 0 }))).toEqual(Array(23).fill('clear'));
    expect(skies(() => ({ cloudCoverTotalPercent: 20, cloudCoverLowPercent: 20, precipitationMmHr: 0 }))).toEqual(Array(23).fill('fair'));
    expect(skies(() => ({ cloudCoverTotalPercent: 50, cloudCoverLowPercent: 50, precipitationMmHr: 0 }))).toEqual(Array(23).fill('partly'));
    expect(skies(() => ({ cloudCoverTotalPercent: 72, cloudCoverLowPercent: 72, precipitationMmHr: 0 }))).toEqual(Array(23).fill('broken'));
    expect(skies(() => ({ cloudCoverTotalPercent: 90, cloudCoverLowPercent: 90, precipitationMmHr: 0 }))).toEqual(Array(23).fill('overcast'));
    // High cirrus alone without cumulus or low/mid cloud renders as high clouds; cumulus afternoon or substantial low cloud keeps overcast.
    const blue = scenarioForecast(SCENARIOS[1]!);
    const blueHigh = {
      ...blue,
      hours: blue.hours.map(hour => ({
        ...hour,
        surface: { ...hour.surface, cloudCoverTotalPercent: 90, cloudCoverLowPercent: 0, cloudCoverMidPercent: 0, cloudCoverHighPercent: 90, precipitationMmHr: 0 },
      })),
    };
    expect([...svg(draw(blueHigh, { axis: blue.hours.map(hour => hour.validAt) })).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'))).toEqual(Array(23).fill('high'));
    const cuUnderCirrus = skies(() => ({ cloudCoverTotalPercent: 90, cloudCoverLowPercent: 0, cloudCoverMidPercent: 0, cloudCoverHighPercent: 90, precipitationMmHr: 0 }));
    expect(cuUnderCirrus[14]).toBe('overcast');
    expect(cuUnderCirrus[0]).toBe('high');
    // Level-less hours still classify high cirrus via band checks, while scalar Cu support blocks 'high'.
    const levelLessHigh = {
      ...base,
      hours: base.hours.map(hour => ({
        ...hour,
        levels: [],
        cloudSupport: 0,
        overdeveloped: false,
        surface: { ...hour.surface, cloudCoverTotalPercent: 90, cloudCoverLowPercent: 0, cloudCoverMidPercent: 0, cloudCoverHighPercent: 90, precipitationMmHr: 0 },
      })),
    };
    expect([...svg(draw(levelLessHigh)).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'))).toEqual(Array(23).fill('high'));
    const levelLessCu = { ...levelLessHigh, hours: levelLessHigh.hours.map(hour => ({ ...hour, cloudSupport: SUPPORT_CUMULUS })) };
    expect([...svg(draw(levelLessCu)).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'))).toEqual(Array(23).fill('overcast'));
    expect(skies(() => ({ cloudCoverTotalPercent: 100, cloudCoverLowPercent: 60, precipitationMmHr: 0 }))).toEqual(Array(23).fill('overcast'));
    // Shallow freezing rain (2 m -3 °C with lowest aloft level at +2 °C) classifies as sleet instead of snow.
    const shallowFreezingRain = {
      ...base,
      hours: base.hours.map((hour, h) => ({
        ...hour,
        modelTerrainM: 500,
        levels: [
          { ...hour.levels[0]!, pressureHpa: 910, heightM: 900, temperatureC: 2.0, dewPointC: 1.5 },
          { ...hour.levels[0]!, pressureHpa: 800, heightM: 2000, temperatureC: -3.0, dewPointC: -4.0 },
        ],
        surface: { ...hour.surface, cloudCoverTotalPercent: 95, temperatureC: -3.0, dewPointC: -3.5, precipitationMmHr: h === 13 ? 1.5 : 0 },
      })),
    };
    const freezingDrawn = draw(shallowFreezingRain);
    expect([...svg(freezingDrawn).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'))[12]).toBe('sleet');
    expect(freezingDrawn.readout(at(13))).toContain('sleet');
    // Heavy rain in a single hour of a 6 h Meteogram slot still shows a wet symbol above the rain bar.
    const shift = (hour: PublishedForecastHour, d: number) => ({ ...hour, validAt: new Date(Date.parse(hour.validAt) + d * 86_400_000).toISOString() });
    const threeDayHours = [0, 1, 2].flatMap(d => base.hours.map((hour, h) => ({
      ...shift(hour, d),
      surface: { ...hour.surface, cloudCoverTotalPercent: 20, precipitationMmHr: d === 1 && h === 12 ? 6 : 0 },
    })));
    const threeDayKeys = [...new Set(threeDayHours.map(hour => localDateKey(hour.validAt, timeZone)))];
    const threeDayFc = { ...base, hours: threeDayHours };
    const threeDayDays = threeDayKeys.map(key => ({ key, daylight: daylightForDate(threeDayFc, key, timeZone) }));
    const sixHourSkies = [...svg(draw(threeDayFc, { axis: threeDayHours.map(hour => hour.validAt), days: threeDayDays, width: 250 })).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'));
    expect(sixHourSkies).toContain('heavy');
    expect(skies(h => ({ cloudCoverTotalPercent: 90, precipitationMmHr: h === 13 ? 0.3 : 0 }))[12]).toBe('drizzle');
    expect(skies(h => ({ cloudCoverTotalPercent: 45, precipitationMmHr: h === 13 ? 0.3 : 0 }))[12]).toBe('light-showers');
    expect(skies(h => ({ cloudCoverTotalPercent: 90, precipitationMmHr: h === 13 ? 1 : 0 }))[12]).toBe('rain');
    expect(skies(h => ({ cloudCoverTotalPercent: 45, precipitationMmHr: h === 13 ? 1 : 0 }))[12]).toBe('showers');
    expect(skies(h => ({ cloudCoverTotalPercent: 90, precipitationMmHr: h === 13 ? 4 : 0 }))[12]).toBe('heavy');
    expect(skies(h => ({ cloudCoverTotalPercent: 90, temperatureC: 2, dewPointC: 0.5, precipitationMmHr: h === 13 ? 1 : 0 }))[12]).toBe('sleet');
    expect(skies(h => ({ cloudCoverTotalPercent: 90, temperatureC: -2, dewPointC: -3, precipitationMmHr: h === 13 ? 0.4 : 0 }), undefined, coldLevels)[12]).toBe('light-snow');
    expect(skies(h => ({ cloudCoverTotalPercent: 45, temperatureC: -2, dewPointC: -3, precipitationMmHr: h === 13 ? 1 : 0 }), undefined, coldLevels)[12]).toBe('snow-showers');
    expect(skies(h => ({ cloudCoverTotalPercent: 90, temperatureC: -2, dewPointC: -3, precipitationMmHr: h === 13 ? 1.5 : 0 }), undefined, coldLevels)[12]).toBe('snow');
    expect(skies(h => ({ cloudCoverTotalPercent: 90, temperatureC: -2, dewPointC: -3, precipitationMmHr: h === 13 ? 3 : 0 }), undefined, coldLevels)[12]).toBe('heavy-snow');
    // Star reason codes without flags: the factor's index (night 0, wind aloft 6, storm 14).
    const reason = (code: number) => (h: number): Record<string, Cell> => ({ ...rated(h === 13 ? code : 0), 'star-rating-reason': valid(h === 13 ? code : 0) });
    expect(skies(() => ({ cloudCoverTotalPercent: 85, precipitationMmHr: 1, capeJkg: 0 }), reason(14))[12]).toBe('storm');
    expect(skies(() => ({ cloudCoverTotalPercent: 45, precipitationMmHr: 0, capeJkg: 0 }), h => ({ 'storm-level': valid(h === 13 ? 1 : 0) }))[12]).toBe('dry-storm');
    expect(skies(() => ({ cloudCoverTotalPercent: 45, precipitationMmHr: 0, capeJkg: 0 }), reason(14))[12]).toBe('storm');
    expect(skies(() => ({ cloudCoverTotalPercent: 45, precipitationMmHr: 1, capeJkg: 0 }), reason(14))[12]).toBe('thunder-showers');
    expect(skies(() => ({ cloudCoverTotalPercent: 85, precipitationMmHr: 1, capeJkg: 0 }), reason(6))[12]).toBe('rain');
    // At night the rating has no say: high CAPE with rain is a storm.
    expect(skies(h => ({ cloudCoverTotalPercent: 85, precipitationMmHr: h < 3 ? 2 : 0, capeJkg: 1500 }))[0]).toBe('storm');
  });

  it('draws the map\'s bolt at the point as a storm, both levels alike, where the build publishes storm levels', () => {
    const sky = (h: number, frames: (h: number) => Record<string, Cell>, surface: Surface = { cloudCoverTotalPercent: 85, precipitationMmHr: 1, capeJkg: 0 }) =>
      [...svg(draw(forecast(() => surface), { frames })).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'))[h];
    const level = (value: number, extra: Record<string, Cell> = {}) => (h: number): Record<string, Cell> => ({ 'storm-level': valid(h === 2 ? value : 0), ...extra });
    // A night storm from level 2 or 3 at hour 2; the old CAPE rule no longer adds one at level 0.
    expect([sky(1, level(2)), sky(1, level(3)), sky(1, level(0), { cloudCoverTotalPercent: 85, precipitationMmHr: 2, capeJkg: 1500 })]).toEqual(['storm', 'storm', 'rain']);
    // A storm factor keeps its mark at level 0; a hazard that is no storm draws the bolt's storm.
    expect([sky(12, h => ({ 'storm-level': valid(0), ...rated(h === 13 ? 14 : 0), 'star-rating-reason': valid(h === 13 ? 14 : 0) })), sky(12, h => ({ 'storm-level': valid(h === 13 ? 2 : 0), ...rated(h === 13 ? 6 : 0), 'star-rating-reason': valid(h === 13 ? 6 : 0) }))])
      .toEqual(['storm', 'storm']);
  });

  it('draws a storm on the TEST-01 cases where their hazards hold one, and never from CAPE where the level is published', () => {
    const isStormSky = (id: string | null | undefined) => id === 'storm' || id === 'thunder-showers' || id === 'dry-storm';
    const sky = (h: number, frames: (h: number) => Record<string, Cell>) =>
      [...svg(draw(forecast(() => ({ precipitationMmHr: 2, capeJkg: 1500 })), { frames })).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'))[h - 1];
    for (const c of HAZARD_CASES) {
      const at = c.night ? 2 : 13, layers = starHour(c.stars, c.factor, c.flags, c.raw).layers as Record<string, Cell>;
      expect([c.name, isStormSky(sky(at, h => h === at ? layers : {}))]).toEqual([c.name, c.views.meteogram]);
    }
  });

  it('reserves the storm bolt and thunderstorm readout for direct storm hazards, never dry CAPE storm-risk advisories', () => {
    const model: StarModel = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
    const rate = (gustKmh: number, rainMmHr: number) => {
      const colInput: StarRatingInput = {
        daylight: true, terrainM: 500, reliefM: 0, ridgeM: 500, thermalTopM: 3500, thermalVelocityMps: 2.4,
        effectiveCloudLimitM: 2500, surfaceLclM: 3100, mixedLayerLclM: 3800, saturatedLayerM: null,
        thermalTopRhPercent: 60, surfacePressureHpa: 950, wind10mMps: 10 / 3.6, gust10mMps: gustKmh / 3.6,
        blMeanWindMps: 12 / 3.6, lowWindMps: 0, nearWindMps: 0, clearWindMps: 12 / 3.6,
        capeJkg: 1000, lowCloudPercent: 10
      };
      return finishStarRating(rateStarColumn(colInput, model), rainMmHr, 0, stormBolt(rainMmHr, 1000, model));
    };
    const renderAt13 = (gustKmh: number, rainMmHr: number, stormLevel: number) => {
      const rating = rate(gustKmh, rainMmHr);
      const layers = starHour(
        rating.status === 'hazard' ? 'hazard' : rating.stars!, rating.factor, rating.flags,
        { 'wind-gust-10m': gustKmh / 3.6, 'precip-rate': rainMmHr, 'cape-jkg': 1000, 'storm-level': stormLevel }, rating.checks
      ).layers as Record<string, Cell>;
      const drawn = draw(forecast(() => ({ cloudCoverTotalPercent: 5, precipitationMmHr: rainMmHr, capeJkg: 1000, windGustMps: gustKmh / 3.6 })), { frames: h => h === 13 ? layers : {} });
      return { rating, sky: [...svg(drawn).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'))[12], readout: drawn.readout(at(13)) };
    };

    // Dry CAPE = 1000 J/kg, rain = 0, storm-level = 0 across the 35.549 / 35.551 km/h gust tie-break:
    // factor flips from 'storms' (storm-risk advisory) to 'gusts', but neither shows a storm bolt or thunderstorm readout.
    const stormRisk = renderAt13(35.549, 0, 0), gustCap = renderAt13(35.551, 0, 0);
    expect([stormRisk.rating.factor, gustCap.rating.factor]).toEqual(['storms', 'gusts']);
    expect(stormRisk.sky).toBe('clear');
    expect(gustCap.sky).toBe('clear');
    expect(stormRisk.readout).toBe(gustCap.readout);
    expect(stormRisk.readout).not.toContain('thunderstorm');

    // Wet storm from storm-level = 2 or direct CAPE = 1000, rain = 0.5 mm/h storm hazard renders storm/thundershowers + thunderstorm readout.
    const wetHazard = renderAt13(18, 0.5, 0);
    expect(wetHazard.rating).toMatchObject({ status: 'hazard', factor: 'storm' });
    expect(wetHazard.sky).toBe('thunder-showers');
    expect(wetHazard.readout).toContain('thunderstorm');

    const boltLayers = starHour(3, 'climb', 0, { 'precip-rate': 0.5, 'cape-jkg': 1000, 'storm-level': 2 }).layers as Record<string, Cell>;
    const boltDrawn = draw(forecast(() => ({ cloudCoverTotalPercent: 85, precipitationMmHr: 0.5, capeJkg: 1000 })), { frames: h => h === 13 ? boltLayers : {} });
    expect([...svg(boltDrawn).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'))[12]).toBe('storm');
    expect(boltDrawn.readout(at(13))).toContain('thunderstorm');

    const dryBoltLayers = starHour(0, 'storm', 0, { 'precip-rate': 0, 'cape-jkg': 800, 'storm-level': 1 }).layers as Record<string, Cell>;
    const dryBoltDrawn = draw(forecast(() => ({ cloudCoverTotalPercent: 30, precipitationMmHr: 0, capeJkg: 800 })), { frames: h => h === 13 ? dryBoltLayers : {} });
    expect([...svg(dryBoltDrawn).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'))[12]).toBe('dry-storm');
    expect(dryBoltDrawn.readout(at(13))).toContain('dry lightning');

    // A dry bolt from a nearby cell needs confirmed local rain below the threshold (#1705).
    for (const [precipitationMmHr, warning] of [[0.299, 'dry lightning'], [0.3, 'thunderstorm'], [0.301, 'thunderstorm']] as const) {
      const view = draw(forecast(() => ({ precipitationMmHr })), { frames: h => h === 13 ? dryBoltLayers : {} });
      expect(view.readout(at(13))).toContain(warning);
    }

    // Unassessed fallback (frame returns undefined) keeps high-CAPE + rain thunderstorm detection.
    const unassessed = draw(forecast(() => ({ cloudCoverTotalPercent: 85, precipitationMmHr: 2, capeJkg: 1500 })), { frame: () => undefined });
    expect([...svg(unassessed).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'))[12]).toBe('storm');
    expect(unassessed.readout(at(13))).toContain('thunderstorm');
  });

  it('shows the moon at night and the sun by day', () => {
    const drawn = svg(draw(forecast(() => ({ cloudCoverTotalPercent: 0, precipitationMmHr: 0 }))));
    expect(drawn.querySelector('.wg-mg-symbol .wg-mg-moon')).not.toBeNull();
    expect(drawn.querySelector('.wg-mg-symbol .wg-mg-sun')).not.toBeNull();
  });

  it('draws cloud at its height, hour by hour, thicker cover more opaque; the model\'s own high cloud streaks the top', () => {
    const clouds = (surface: (h: number) => Surface, tops: PublishedForecastHour['cloudBandTops'] = GFS_TOPS) =>
      [...svg(draw(withTops(forecast(surface), tops))).querySelectorAll('.wg-mg-cloud')].filter(e => e.classList.contains('is-cirrus'));
    const high = clouds(() => ({ cloudCoverTotalPercent: 80, cloudCoverLowPercent: 0, cloudCoverMidPercent: 0, cloudCoverHighPercent: 80 }));
    expect(high.length).toBeGreaterThanOrEqual(20);
    const ys = high.map(e => box(e).y0);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(1);
    const thin = clouds(() => ({ cloudCoverTotalPercent: 30, cloudCoverLowPercent: 0, cloudCoverMidPercent: 0, cloudCoverHighPercent: 30 }))[0]!;
    expect(shade(thin)).toBeLessThan(shade(high[0]!));
    expect(clouds(() => ({ cloudCoverTotalPercent: 0, cloudCoverLowPercent: 0, cloudCoverMidPercent: 0, cloudCoverHighPercent: 0 }))).toHaveLength(0);
    // Disjoint low and middle decks make the whole total: the model's high cover is 0, so no high deck is invented.
    expect(clouds(() => ({ cloudCoverTotalPercent: 100, cloudCoverLowPercent: 50, cloudCoverMidPercent: 50, cloudCoverHighPercent: 0 }))).toHaveLength(0);
    // A model without its own bands (HRDPS, WRF): high cover is unknown, and the total alone draws no streak.
    expect(clouds(() => ({ cloudCoverTotalPercent: 80, cloudCoverLowPercent: 0 }), null)).toHaveLength(0);
  });

  it('draws wind and gust curves on a scale fitted to them, with a WMO barb under each symbol', () => {
    const drawn = svg(draw(forecast(() => ({ windSpeedMps: 10, windGustMps: 15, windDirectionDeg: 270 }))));
    expect(drawn.querySelector('.wg-mg-wind')).not.toBeNull();
    expect(drawn.querySelector('.wg-mg-gust-line')).not.toBeNull();
    const barbs = [...drawn.querySelectorAll('.wg-mg-barb')].map(g => Number(/translate\(([\d.]+)/.exec(g.getAttribute('transform')!)![1]));
    // One barb per hourly symbol, under it.
    expect(barbs).toHaveLength(23);
    const symbols = [...drawn.querySelectorAll('.wg-mg-symbol')].map(g => Number(/translate\(([\d.]+)/.exec(g.getAttribute('transform')!)![1]));
    // A west wind's staff points left from its foot, half a staff right of the hour.
    barbs.forEach((bx, i) => expect(bx).toBeCloseTo(symbols[i]! + 6.5, 1));
    // 10 m/s is 19 kt: two feathers, in the barb tier colours.
    expect(drawn.querySelector('.wg-mg-barb')!.classList.length).toBeGreaterThan(1);
    expect(drawn.querySelector('.wg-mg-barb .wg-barb')).not.toBeNull();
  });

  it.each([
    ['metric', 96.2 / 3.6, 97], ['metric', 25, 90], ['imperial', 9, 21], ['imperial', null, null]
  ] as const)('uses the card gust in both %s readouts at %s m/s', (system, windGustMps, expected) => {
    const drawn = draw(forecast(() => ({ windSpeedMps: 5, windDirectionDeg: 90, windGustMps })), { system });
    const wind = parse(drawn.cursor(at(13))).querySelector('.wg-mg-val-wind')!.textContent;
    expect(wind).toBe(`E ${system === 'metric' ? 18 : 11}${expected === null ? '' : ` G${expected}`}`);
    const said = drawn.readout(at(13));
    if (expected === null) expect(said).not.toContain('gusts');
    else expect(said).toContain(`gusts ${expected} ${system === 'metric' ? 'km/h' : 'mph'}`);
  });

  it('never draws or reads a gust below the mean wind', () => {
    const drawn = draw(forecast(() => ({ windSpeedMps: 10, windGustMps: 4, windDirectionDeg: 90 })));
    const d = (cls: string) => svg(drawn).querySelector(cls)!.getAttribute('d');
    expect(d('.wg-mg-gust-line')).toBe(d('.wg-mg-wind'));
    expect(drawn.readout(at(13))).toMatch(/wind E 36 km\/h, gusts 36 km\/h$/);
  });

  it('leaves a dry slot without cloud data unmarked; a named high or low takes the cursor\'s temperature', () => {
    expect(svg(draw(forecast(() => ({ cloudCoverTotalPercent: null, precipitationMmHr: 0 })))).querySelector('.wg-mg-symbol')).toBeNull();
    const drawn = draw(forecast(h => ({ temperatureC: h === 14 ? 30 : 10 })));
    expect([...parse(drawn.cursor(at(14))).querySelectorAll('.wg-mg-val-temp')]).toHaveLength(0);
    expect([...parse(drawn.cursor(at(10))).querySelectorAll('.wg-mg-val-temp')]).toHaveLength(1);
  });

  it('centres a calm ring on its hour and gives 3-hourly data 3 h slots', () => {
    const calm = svg(draw(forecast(() => ({ windSpeedMps: 0.5, windDirectionDeg: 90 }))));
    const bx = [...calm.querySelectorAll('.wg-mg-barb')].map(g => Number(/translate\(([\d.]+)/.exec(g.getAttribute('transform')!)![1]));
    const sx = [...calm.querySelectorAll('.wg-mg-symbol')].map(g => Number(/translate\(([\d.]+)/.exec(g.getAttribute('transform')!)![1]));
    expect(bx).toEqual(sx);
    const threeHourly = base.hours.filter((_, h) => h % 3 === 0);
    expect(svg(draw({ ...base, hours: threeHourly }, { axis: threeHourly.map(hour => hour.validAt) })).querySelectorAll('.wg-mg-symbol')).toHaveLength(7);
  });

  it('keeps the rain value at the cursor on the day\'s low', () => {
    const drawn = draw(forecast(h => ({ precipitationMmHr: 1.5, temperatureC: h === 5 ? 2 : 10 + h / 4 })));
    expect([...parse(drawn.cursor(at(5))).querySelectorAll('.wg-mg-val-rain')]).toHaveLength(1);
    // A low at the left edge leaves only a row up for it.
    const edge = draw(forecast(h => ({ precipitationMmHr: 1.5, temperatureC: h === 0 ? 2 : 10 + h / 4 })), { width: 365 });
    expect([...parse(edge.cursor(at(0))).querySelectorAll('.wg-mg-val-rain')]).toHaveLength(1);
    const warming = draw(forecast(h => ({ precipitationMmHr: 1.5, temperatureC: 3 + h * 0.4 })), { height: 300 });
    expect([...parse(warming.cursor(at(0))).querySelectorAll('.wg-mg-val-rain')]).toHaveLength(1);
    // Hours before the low, the rain value keeps off its label.
    const low = svg(drawn).querySelector('.wg-mg-low')!, lx = Number(low.getAttribute('x')), ly = Number(low.getAttribute('y'));
    for (const h of [2, 3, 4]) for (const tag of parse(drawn.cursor(at(h))).querySelectorAll('.wg-mg-val-rain')) {
      const tx = Number(tag.getAttribute('x')), w = tag.textContent!.length * 5.4, a = tag.getAttribute('text-anchor') === 'end' ? tx - w : tx;
      expect(Math.abs(Number(tag.getAttribute('y')) - ly) >= 11 || a > lx + 6 || a + w < lx - 6).toBe(true);
    }
  });

  it('keeps symbols apart and barbs evenly stepped when the data turns 3-hourly or the chart narrows', () => {
    const mixed = base.hours.filter((_, h) => h < 12 || h % 3 === 0);
    const xs = (drawn: ReturnType<typeof draw>, cls: string) => [...svg(drawn).querySelectorAll(cls)].map(g => Number(/translate\(([\d.]+)/.exec(g.getAttribute('transform')!)![1]));
    const sym = xs(draw({ ...base, hours: mixed }, { axis: mixed.map(hour => hour.validAt) }), '.wg-mg-symbol');
    sym.slice(1).forEach((v, i) => expect(v - sym[i]!).toBeGreaterThanOrEqual(11));
    expect(sym.length).toBe(11 + 4);
    const barbs = xs(draw(forecast(() => ({ windSpeedMps: 5, windDirectionDeg: 0 })), { width: 365 }), '.wg-mg-barb');
    const steps = new Set(barbs.slice(1).map((v, i) => Math.round(v - barbs[i]!)));
    expect(steps.size).toBe(1);
  });

  it('draws no cloud the profile gives no height for, and keeps cloud inside its panel', () => {
    // With no profile there is no layer to carry the model's 90% low cover, nor a height for its high band: neither is drawn.
    const flat = withTops(forecast(() => ({ cloudCoverTotalPercent: 90, cloudCoverLowPercent: 90, cloudCoverHighPercent: 40 })), GFS_TOPS);
    const bare = svg(draw({ ...flat, hours: flat.hours.map(h => ({ ...h, levels: [] })) }));
    expect([...bare.querySelectorAll('.wg-mg-cloud')].filter(e => !e.classList.contains('is-cirrus'))).toHaveLength(0);
    expect(bare.querySelector('.wg-mg-cloud.is-cirrus')).toBeNull();
    // With one, the high band shades from its own base, inside the panel.
    const drawn = svg(draw(flat));
    const high = [...drawn.querySelectorAll('.wg-mg-cloud.is-cirrus')].map(e => (box(e).y0 + box(e).y1) / 2);
    expect(high.length).toBeGreaterThanOrEqual(20);
    const clip = drawn.querySelector('[id="t-mg-cloud-clip"] rect')!;
    const [top, bottom] = [Number(clip.getAttribute('y')), Number(clip.getAttribute('y')) + Number(clip.getAttribute('height'))];
    for (const y of high) expect(y >= top && y <= bottom).toBe(true);
    expect(drawn.querySelector('g[clip-path="url(#t-mg-cloud-clip)"] .wg-mg-cloud')).not.toBeNull();
    // The scale doesn't follow the day's cirrus: the panel reaches the model's high band with or without high cover.
    const ticks = (high: number) => [...svg(draw(withTops(forecast(() => ({ cloudCoverTotalPercent: high, cloudCoverLowPercent: 0, cloudCoverHighPercent: high })), GFS_TOPS)))
      .querySelectorAll('text')].map(t => t.textContent).join('|');
    expect(ticks(0)).toBe(ticks(80));
  });

  it('steps 3-hourly data off the clock\'s 3 h marks evenly', () => {
    const odd = base.hours.filter((_, h) => h % 3 === 1);
    const barbs = [...svg(draw({ ...base, hours: odd.map(hour => ({ ...hour, surface: { ...hour.surface, windSpeedMps: 5 } })) }, { axis: odd.map(hour => hour.validAt), width: 250 })).querySelectorAll('.wg-mg-barb')]
      .map(g => Number(/translate\(([\d.]+)/.exec(g.getAttribute('transform')!)![1]));
    expect(barbs.length).toBeGreaterThanOrEqual(3);
    expect(new Set(barbs.slice(1).map((v, i) => Math.round(v - barbs[i]!))).size).toBe(1);
  });

  it('shades a real low layer with the model\'s low cover instead of adding a deck under it', () => {
    const day = recorded('rangitikei'), fc = day.forecast, tz = fc.site.timeZone;
    const drawn = renderMeteogram({
      hours: fc.hours, axis: fc.hours.map(h => h.validAt), days: [{ key: day.date, daylight: daylightForDate(fc, day.date, tz) }], timeZone: tz,
      width: 600, height: 320, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: true, idPrefix: 'r',
    });
    const supported = fc.hours.filter(h => localDateKey(h.validAt, tz) === day.date && h.levels.length).flatMap(h => {
      const layers = analyzeHourCloudLayers(h, hourSampling(h)).layers, low = layers.filter(l => l.baseM < (h.modelTerrainM ?? 0) + 2000);
      return low.some(l => l.kind === 'stratiform' && l.coverPercent === h.surface.cloudCoverLowPercent) ? [{ h, layers }] : [];
    });
    expect(supported.length).toBeGreaterThan(0);
    const cells = [...svg(drawn).querySelectorAll('.wg-mg-cloud:not(.is-cirrus)')];
    for (const { h, layers } of supported) {
      const cx = cursorX(drawn, h.validAt);
      const here = cells.filter(c => box(c).x0 < cx && box(c).x1 > cx);
      expect(here.length).toBeGreaterThan(0);
      expect(here.length).toBeLessThanOrEqual(layers.length);
      // The lowest cell carries the model's low cover.
      const lowest = here.reduce((m, c) => box(c).y1 > box(m).y1 ? c : m);
      expect(shade(lowest)).toBeGreaterThanOrEqual(0.06 + 0.84 * Math.min(h.surface.cloudCoverLowPercent!, h.surface.cloudCoverTotalPercent ?? 100) / 100 - 0.01);
    }
  });

  it('keeps weather symbols readable: a phone day every 2 h in line with its barbs, hourly when wide, never one a day on a small phone', () => {
    const at = (g: Element) => /translate\(([\d.]+) [\d.]+\)(?: scale\(([\d.]+)\))?/.exec(g.getAttribute('transform')!)!;
    const symbols = (drawn: Element) => [...drawn.querySelectorAll('.wg-mg-symbol')].map(g => ({ x: Number(at(g)[1]), scale: Number(at(g)[2]) }));
    const phone = svg(draw(base, { width: 340 })), sym = symbols(phone);
    expect(sym.length).toBeGreaterThanOrEqual(8);
    for (const s of sym) expect(s.scale).toBeGreaterThanOrEqual(0.76);
    for (let i = 1; i < sym.length; i++) expect(sym[i]!.x - sym[i - 1]!.x).toBeGreaterThanOrEqual(18);
    const barbs = [...phone.querySelectorAll('.wg-mg-barb')].map(g => Number(at(g)[1]));
    // A barb sits within half its staff of its hour.
    expect(sym.every(s => barbs.some(b => Math.abs(b - s.x) <= 6.6))).toBe(true);
    expect(barbs.length).toBe(sym.length);
    expect(symbols(svg(draw(base, { width: 1200 }))).length).toBeGreaterThanOrEqual(20);
    // Three days on a small phone: every 6 h, smaller, not one a day.
    const hours = [0, 1, 2].flatMap(d => base.hours.map(h => ({ ...h, validAt: new Date(Date.parse(h.validAt) + d * 86_400_000).toISOString() })));
    const fc = { ...base, hours }, axis = hours.map(h => h.validAt);
    const days = [...new Set(axis.map(at => localDateKey(at, timeZone)))].map(key => ({ key, daylight: daylightForDate(fc, key, timeZone) }));
    // Smallest phone and either side of the move to full-size symbols.
    for (const width of [230, 271, 272]) expect(symbols(svg(draw(fc, { width, axis, days }))).length).toBeGreaterThanOrEqual(days.length * 4 - 2);
  });

  it('keeps the midday barb where hourly data turns 3-hourly', () => {
    const handover = base.hours.filter((_, h) => h <= 11 || (h - 11) % 3 === 0);
    const drawn = draw({ ...base, hours: handover.map(hour => ({ ...hour, surface: { ...hour.surface, windSpeedMps: 5, windDirectionDeg: 270 } })) }, { axis: handover.map(hour => hour.validAt), width: 170 });
    const barbs = [...svg(drawn).querySelectorAll('.wg-mg-barb')].map(g => Number(/translate\(([\d.]+)/.exec(g.getAttribute('transform')!)![1]) - 6.5);
    const hourPx = (cursorX(drawn, at(14)) - cursorX(drawn, at(11))) / 3, noon = cursorX(drawn, at(11)) + hourPx;
    expect(barbs.some(bx => Math.abs(bx - noon) <= 2.01 * hourPx)).toBe(true);
    // Wider, where 11:00 sits close to 10:00: the pick nearer midday wins, for symbols and barbs.
    const wide = draw({ ...base, hours: handover.map(hour => ({ ...hour, surface: { ...hour.surface, windSpeedMps: 5, windDirectionDeg: 270, cloudCoverTotalPercent: 0 } })) }, { axis: handover.map(hour => hour.validAt), width: 260 });
    const x11 = cursorX(wide, at(11));
    for (const cls of ['.wg-mg-symbol', '.wg-mg-barb']) {
      const xs = [...svg(wide).querySelectorAll(cls)].map(g => Number(/translate\(([\d.]+)/.exec(g.getAttribute('transform')!)![1]));
      expect(xs.some(v => Math.abs(v - x11) <= 7), cls).toBe(true);
    }
  });

  it('gives a once-a-day symbol the day\'s daylight weather, not a night shower', () => {
    const shift = (hour: PublishedForecastHour, d: number) => ({ ...hour, validAt: new Date(Date.parse(hour.validAt) + d * 86_400_000).toISOString() });
    const hours = [0, 1, 2, 3, 4, 5, 6].flatMap(d => base.hours.map(hour => shift(hour, d)))
      .map((hour, i) => ({ ...hour, surface: { ...hour.surface, cloudCoverTotalPercent: 0, precipitationMmHr: i % 24 < 5 || i % 24 >= 21 ? 3 : 0 } }));
    const keys = [...new Set(hours.map(hour => localDateKey(hour.validAt, timeZone)))];
    const fc = { ...base, hours }, days = keys.map(key => ({ key, daylight: daylightForDate(fc, key, timeZone) }));
    const skies = [...svg(draw(fc, { axis: hours.map(hour => hour.validAt), days, width: 260 })).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'));
    expect(skies.length).toBeGreaterThan(3);
    expect(skies.every(sky => sky === 'clear')).toBe(true);
  });

  it('draws dew point dashed, sea-level pressure on its own scale, and the freezing level over the clouds', () => {
    const fc = forecast(h => ({ temperatureC: 12, dewPointC: 4 + h / 6 }));
    const drawn = draw({ ...fc, hours: fc.hours.map((hour, h) => ({ ...hour, modelTerrainM: 500, surfacePressureHpa: 950 + h / 4 })) }), doc = svg(drawn);
    expect(doc.querySelector('.wg-mg-dew')!.getAttribute('d')).toMatch(/^M/);
    // 950 hPa at 500 m is about 1009 hPa at sea level; the line rises with the pressure.
    const label = doc.querySelector('.wg-mg-pressure-label')!.textContent!;
    expect(label).toMatch(/^10(09|1\d)$/);
    const ys = [...doc.querySelector('.wg-mg-pressure')!.getAttribute('d')!.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map(m => Number(m[1]));
    expect(ys.at(-1)!).toBeLessThan(ys[0]!);
    // 12 °C at the ground, cooling 6.5 °C/km in the fixture's own levels: freezing near 2 km over it, drawn in the cloud panel.
    const fl = doc.querySelector('.wg-mg-freezing-level');
    expect(fl).not.toBeNull();
    expect(doc.querySelector('.wg-mg-freezing-label')!.textContent).toBe('0°');
    expect(drawn.readout(at(13))).toMatch(/freezing level [\d,]+ m, QNH 10\d\d hPa/);
    // No pressure from the model: no line.
    expect(svg(draw({ ...fc, hours: fc.hours.map(hour => ({ ...hour, surfacePressureHpa: null })) })).querySelector('.wg-mg-pressure')).toBeNull();
  });

  it('names the pressure line on a rainy day whatever its height, moving its label clear of the rain scale', () => {
    // The line's end runs top to bottom of the panel as the trend steepens; the label always draws, never over a rain label.
    const fc = forecast(h => ({ temperatureC: 12, precipitationMmHr: h === 9 ? 3 : 0 }));
    for (const width of [380, 720]) for (const end of [-12, -6, 0, 6, 12]) {
      const doc = svg(draw({ ...fc, hours: fc.hours.map((hour, h) => ({ ...hour, modelTerrainM: 500, surfacePressureHpa: 950 + end * h / 23 })) }, { width }));
      const label = doc.querySelector('.wg-mg-pressure-label'), rain = [...doc.querySelectorAll('.wg-mg-rain-label')];
      expect(label, `${width} ${end}`).not.toBeNull();
      expect(rain).toHaveLength(2);
      for (const r of rain) expect(Math.abs(Number(r.getAttribute('y')) - Number(label!.getAttribute('y'))), `${width} ${end}`).toBeGreaterThanOrEqual(10);
    }
  });

  it('reads sea-level pressure through the standard atmosphere, so the day\'s heating doesn\'t swing it', () => {
    const fc = forecast(h => ({ temperatureC: 5 + h }));
    const doc = svg(draw({ ...fc, hours: fc.hours.map(hour => ({ ...hour, modelTerrainM: 1500, surfacePressureHpa: 850 })) }));
    const ys = new Set([...doc.querySelector('.wg-mg-pressure')!.getAttribute('d')!.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map(m => m[1]));
    expect(ys.size).toBe(1);
    // 850 hPa at 1,500 m is QNH 1,019 hPa.
    expect(doc.querySelector('.wg-mg-pressure-label')!.textContent).toBe('1019');
    // Without the model's terrain height there's no sea-level reading.
    expect(svg(draw({ ...fc, hours: fc.hours.map(hour => ({ ...hour, modelTerrainM: null, surfacePressureHpa: 850 })) })).querySelector('.wg-mg-pressure')).toBeNull();
  });

  it('takes the highest freezing crossing above a cold night inversion, and names 32° in imperial', () => {
    const level = (heightM: number, temperatureC: number) => ({ ...base.hours[0]!.levels[0]!, heightM, temperatureC });
    const fc = forecast(() => ({ temperatureC: -2 }));
    const hours = fc.hours.map(hour => ({ ...hour, modelTerrainM: 600, levels: [level(1000, 4), level(2000, 2), level(3000, -2)] }));
    const drawn = draw({ ...fc, hours });
    // Warm above the inversion until 2,500 m.
    expect(drawn.readout(at(13))).toMatch(/freezing level 2,500 m/);
    expect(svg(draw({ ...fc, hours }, { system: 'imperial' })).querySelector('.wg-mg-freezing-label')!.textContent).toBe('32°');
  });

  it('caps a humid layer at the model\'s total cover: a mostly clear hour draws faint, a clear one not at all', () => {
    const day = recorded('point-mountain'), fc = day.forecast, tz = fc.site.timeZone, opts = { width: 600, height: 320, system: 'metric' as const, theme: 'paper' as const, frame: () => pointFrame({}), build, southernHemisphere: false, idPrefix: 'p' };
    const render = (total: number) => svg(renderMeteogram({ ...opts, hours: fc.hours.map(h => ({ ...h, surface: { ...h.surface, cloudCoverTotalPercent: total, cloudCoverLowPercent: Math.min(total, h.surface.cloudCoverLowPercent ?? 0) } })), axis: fc.hours.map(h => h.validAt), days: [{ key: day.date, daylight: daylightForDate(fc, day.date, tz) }], timeZone: tz }));
    const ops = (total: number) => [...render(total).querySelectorAll('.wg-mg-cloud')].map(shade);
    // No streak is guessed from the total any more: the strongest shape is the profile's own layer (about 0.62 here).
    expect(Math.max(...ops(100))).toBeGreaterThan(0.5);
    expect(Math.max(...ops(13))).toBeLessThanOrEqual(0.06 + 0.84 * 0.13 + 0.006);
    expect(ops(2)).toHaveLength(0);
  });

  it('caps a stratiform layer at the model\'s own band cover by its pressure: a humid middle layer the model keeps clear isn\'t drawn; cumulus stays', () => {
    const day = recorded('roldanillo'), fc = day.forecast, tz = fc.site.timeZone;
    const render = (forecast: SiteForecast) => renderMeteogram({
      hours: forecast.hours, axis: forecast.hours.map(h => h.validAt), days: [{ key: day.date, daylight: daylightForDate(forecast, day.date, tz) }], timeZone: tz,
      width: 600, height: 320, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: false, idPrefix: 'r',
    });
    // Mid level (2.5 to 6 km over the ground: about 750 to 450 hPa here) stratiform layers, and the hours with one and no convective layer.
    const midLayer = (h: PublishedForecastHour) => analyzeHourCloudLayers(h, hourSampling(h)).layers.some(l => {
      const mid = (l.baseM + l.topM) / 2 - (h.modelTerrainM ?? 0);
      return l.kind === 'stratiform' && mid > 2500 && mid < 6000 && l.coverPercent >= 20;
    });
    const banded = (mid: number, tops: PublishedForecastHour['cloudBandTops'] = GFS_TOPS) =>
      withTops({ ...fc, hours: fc.hours.map(h => ({ ...h, surface: { ...h.surface, cloudCoverMidPercent: mid, cloudCoverHighPercent: 60, cloudCoverTotalPercent: 100 } })) }, tops);
    const hours = banded(100).hours.filter(h => localDateKey(h.validAt, tz) === day.date && h.levels.length && midLayer(h));
    expect(hours.length).toBeGreaterThan(0);
    const asIs = render({ ...fc, hours: fc.hours.map(h => ({ ...h, surface: { ...h.surface, cloudCoverTotalPercent: 100 } })) }), clear = render(banded(0)), full = render(banded(100));
    const crossing = (d: ReturnType<typeof render>, cx: number, kind: string) => [...svg(d).querySelectorAll(`.wg-mg-cloud${kind}`)].filter(c => box(c).x0 < cx && box(c).x1 > cx).length;
    let dropped = 0;
    for (const h of hours) {
      const cx = cursorX(asIs, h.validAt), stratus = ':not(.is-cirrus):not(.is-cumulus)';
      expect(crossing(clear, cx, stratus)).toBeLessThanOrEqual(crossing(full, cx, stratus));
      if (crossing(clear, cx, stratus) < crossing(full, cx, stratus)) dropped++;
      // The model's full middle cover leaves the layer as the profile has it; cumulus and the high streak don't follow the middle band.
      expect(crossing(clear, cx, '.is-cumulus')).toBe(crossing(full, cx, '.is-cumulus'));
      expect([crossing(clear, cx, '.is-cirrus'), crossing(asIs, cx, '.is-cirrus')]).toEqual([1, 0]);
    }
    expect(dropped).toBeGreaterThan(0);
    // The same bounds as fractions of this point's surface pressure (about 852 hPa) cap the same layers.
    const sigma = render(banded(0, { lowTop: 642 / 852, midTop: 350 / 852, ofSurface: true }));
    expect(hours.map(h => crossing(sigma, cursorX(asIs, h.validAt), ':not(.is-cirrus):not(.is-cumulus)'))).toEqual(hours.map(h => crossing(clear, cursorX(asIs, h.validAt), ':not(.is-cirrus):not(.is-cumulus)')));
    expect(clear.readout(hours[0]!.validAt)).toContain('cloud 100% (low ');
    expect(clear.readout(hours[0]!.validAt)).toMatch(/mid 0, high 60\)/);
    expect(asIs.readout(hours[0]!.validAt)).toMatch(/cloud 100%,/);
  });

  it('puts the model\'s low cover on no layer the profile lacks, even with its middle band clear, and never reads a band past the total', () => {
    const day = recorded('roldanillo'), fc = day.forecast, tz = fc.site.timeZone;
    const render = (forecast: SiteForecast) => renderMeteogram({
      hours: forecast.hours, axis: forecast.hours.map(h => h.validAt), days: [{ key: day.date, daylight: daylightForDate(forecast, day.date, tz) }], timeZone: tz,
      width: 600, height: 320, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: false, idPrefix: 'k',
    });
    // Tops that put every layer in the middle band: a deck from under 2 km reaching up into it.
    const lows = fc.hours.filter(h => localDateKey(h.validAt, tz) === day.date && analyzeHourCloudLayers(h, hourSampling(h)).layers.some(l => l.baseM < (h.modelTerrainM ?? 0) + 2000 && l.topM > (h.modelTerrainM ?? 0) + 100));
    expect(lows.length).toBeGreaterThan(0);
    const surface = { cloudCoverTotalPercent: 100, cloudCoverLowPercent: 80, cloudCoverMidPercent: 0, cloudCoverHighPercent: 0 };
    const drawn = render(withTops({ ...fc, hours: fc.hours.map(h => ({ ...h, surface: { ...h.surface, ...surface } })) }, { lowTop: 1100, midTop: 100 }));
    // Where the profile keeps a layer under 2 km, it carries the 80% low cover; where those tops leave it none (the deck reads
    // as middle cloud the model keeps clear), the cover has no height to draw at and the readout alone gives it.
    const drawnAt = lows.map(h => {
      const cx = cursorX(drawn, h.validAt);
      return [...svg(drawn).querySelectorAll('.wg-mg-cloud:not(.is-cirrus)')].filter(c => box(c).x0 < cx && box(c).x1 > cx).map(shade);
    });
    for (const here of drawnAt) if (here.length) expect(Math.max(...here)).toBeGreaterThanOrEqual(0.06 + 0.84 * 0.8 - 0.01);
    expect(drawnAt.some(here => here.length)).toBe(true);
    const bare = lows.find((_, i) => !drawnAt[i]!.length)!;
    expect(bare).toBeDefined();
    expect(drawn.readout(bare.validAt)).toContain('(low 80,');
    // A band above the total (sources disagree) reads as the total — including profile-derived low cover when low is null.
    const readout = render(withTops({ ...fc, hours: fc.hours.map(h => ({ ...h, surface: { ...h.surface, cloudCoverTotalPercent: 50, cloudCoverLowPercent: 60, cloudCoverMidPercent: 0, cloudCoverHighPercent: 90 } })) })).readout(lows[0]!.validAt);
    expect(readout).toContain('cloud 50% (low 50, mid 0, high 50)');
    const lowBandHour = fc.hours.find(h => analyzeHourCloudLayers(h, hourSampling(h)).layers.some(l => l.kind !== 'stratiform' && l.altitudeBand === 'low' && l.coverPercent > 20))!;
    expect(lowBandHour).toBeDefined();
    const lowFromProfile = render(withTops({ ...fc, hours: fc.hours.map(h => ({ ...h, surface: { ...h.surface, cloudCoverTotalPercent: 20, cloudCoverLowPercent: null, cloudCoverMidPercent: 0, cloudCoverHighPercent: 0 } })) })).readout(lowBandHour.validAt);
    expect(lowFromProfile).toContain('cloud 20% (low 20, mid 0, high 0)');
  });

  it('skips capped-out stratiform layers before merging so they neither stretch a cumulus top nor drag an upper base down', () => {
    const level = (pressureHpa: number, heightM: number, temperatureC: number, moist: boolean) => ({
      ...base.hours[0]!.levels[0]!, pressureHpa, heightM, temperatureC, dewPointC: moist ? temperatureC : temperatureC - 20,
    });
    const makeHour = (hour: PublishedForecastHour, levels: PublishedForecastHour['levels'], cuBaseM: number, cuTopM: number, midCover = 0): PublishedForecastHour => ({
      ...hour, modelTerrainM: 0, surfacePressureHpa: 1013, cloudBandTops: GFS_TOPS, levels,
      thermalVelocityMps: 2, thermalTopM: cuTopM, effectiveCloudLimitM: cuBaseM, surfaceLclM: cuBaseM, mixedLayerLclM: cuBaseM,
      cuPotentialM: cuTopM - cuBaseM, cloudCapped: true, overdeveloped: false,
      surface: { ...hour.surface, cloudCoverTotalPercent: 100, cloudCoverLowPercent: 0, cloudCoverMidPercent: midCover, cloudCoverHighPercent: 0 },
    });
    const column = (moistAt: (h: number) => boolean) => [
      [1000, 100, 20], [850, 1500, 12], [750, 2500, 6], [650, 3600, 0], [580, 4400, -5], [520, 5200, -11], [450, 6300, -18], [350, 8100, -32], [300, 9200, -42],
    ].map(([p, z, t]) => level(p!, z!, t!, moistAt(z!)));
    const shapeAt13 = (hours: PublishedForecastHour[]) => {
      const drawn = draw({ ...base, hours });
      const cx = cursorX(drawn, at(13));
      const here = [...svg(drawn).querySelectorAll('.wg-mg-cloud:not(.is-cirrus)')].filter(c => box(c).x0 < cx && box(c).x1 > cx);
      expect(here).toHaveLength(1);
      return box(here[0]!);
    };
    // Case 1: cumulus (2000–4000 m) overlapping a moist middle-band stratiform layer (3600–5200 m) with mid cover 0%.
    const dryCu = base.hours.map(h => makeHour(h, column(() => false), 2000, 4000));
    const withCappedMidAbove = base.hours.map(h => makeHour(h, column(z => z >= 3600 && z <= 5200), 2000, 4000, 0));
    const withUncappedMidAbove = base.hours.map(h => makeHour(h, column(z => z >= 3600 && z <= 5200), 2000, 4000, 100));
    const upperLayers = analyzeHourCloudLayers(withCappedMidAbove[13]!, hourSampling(withCappedMidAbove[13]!)).layers;
    expect(upperLayers.length === 1 && upperLayers[0]!.kind !== 'stratiform').toBe(true);
    expect(shapeAt13(withCappedMidAbove).y0).toBeCloseTo(shapeAt13(dryCu).y0, 2);
    expect(shapeAt13(withUncappedMidAbove).y0).toBeLessThan(shapeAt13(dryCu).y0 - 5);

    // Case 2: capped-to-0 middle-band stratiform layer (3600–4400 m) below an overlapping upper cumulus layer (4200–5400 m).
    const dryUpperCu = base.hours.map(h => makeHour(h, column(() => false), 4200, 5400));
    const withCappedMidBelow = base.hours.map(h => makeHour(h, column(z => z >= 3600 && z <= 4400), 4200, 5400, 0));
    const withUncappedMidBelow = base.hours.map(h => makeHour(h, column(z => z >= 3600 && z <= 4400), 4200, 5400, 100));
    const lowerLayers = analyzeHourCloudLayers(withCappedMidBelow[13]!, hourSampling(withCappedMidBelow[13]!)).layers;
    expect(lowerLayers.some(l => l.kind === 'stratiform')).toBe(false);
    expect(shapeAt13(withCappedMidBelow).y1).toBeCloseTo(shapeAt13(dryUpperCu).y1, 2);
    // 600 m at 4 km is a few px on the pressure axis; the blur is 1 px vertically.
    expect(shapeAt13(withUncappedMidBelow).y1).toBeGreaterThan(shapeAt13(dryUpperCu).y1 + 2);
  });

  it('caps a high-band stratiform layer at cloudCoverHighPercent (ICON sigma 0.4 * Ps over sea level)', () => {
    const ICON_TOPS = { lowTop: 0.8, midTop: 0.4, ofSurface: true } as const;
    const level = (pressureHpa: number, heightM: number, temperatureC: number, moist: boolean) => ({
      ...base.hours[0]!.levels[0]!, pressureHpa, heightM, temperatureC, dewPointC: moist ? temperatureC : temperatureC - 20,
    });
    // Ps = 1020 hPa => midTop = 0.4 * 1020 = 408 hPa (~7,100 m); moist layer at 400–300 hPa (~7,300–9,200 m) sits in the high band.
    const levels = [
      [1000, 100, 15, false], [850, 1500, 8, false], [700, 3100, -2, false], [500, 5600, -18, false],
      [420, 6900, -28, false], [380, 7600, -34, true], [340, 8300, -40, true], [300, 9200, -46, false],
    ].map(([p, z, t, m]) => level(p as number, z as number, t as number, m as boolean));
    const hoursFor = (high: number, mid: number) => base.hours.map(h => ({
      ...h, modelTerrainM: 0, surfacePressureHpa: 1020, cloudBandTops: ICON_TOPS, levels,
      thermalVelocityMps: 0, thermalTopM: null, effectiveCloudLimitM: null, surfaceLclM: null, mixedLayerLclM: null,
      cloudCapped: false, overdeveloped: false,
      surface: { ...h.surface, cloudCoverTotalPercent: 100, cloudCoverLowPercent: 0, cloudCoverMidPercent: mid, cloudCoverHighPercent: high },
    }));
    const drawnClearHigh = draw({ ...base, hours: hoursFor(0, 100) });
    const drawnOvercastHigh = draw({ ...base, hours: hoursFor(80, 0) });
    const stratusAt13 = (drawn: ReturnType<typeof draw>) => {
      const cx = cursorX(drawn, at(13));
      return [...svg(drawn).querySelectorAll('.wg-mg-cloud:not(.is-cirrus):not(.is-cumulus)')].filter(c => box(c).x0 < cx && box(c).x1 > cx);
    };
    expect(stratusAt13(drawnClearHigh)).toHaveLength(0);
    expect(stratusAt13(drawnOvercastHigh)).toHaveLength(1);
    // The model's high band shades from the top of that layer up, never under it.
    const cx = cursorX(drawnOvercastHigh, at(13)), here = (kind: string) => [...svg(drawnOvercastHigh).querySelectorAll(`.wg-mg-cloud${kind}`)].filter(c => box(c).x0 < cx && box(c).x1 > cx);
    expect(here('.is-cirrus')).toHaveLength(1);
    expect(box(here('.is-cirrus')[0]!).y1).toBeLessThanOrEqual(box(here(':not(.is-cirrus):not(.is-cumulus)')[0]!).y0 + 1);
  });

  it('leaves cumulus reaching into the middle band as its regime draws it: instant middle cover leaves out subgrid cumulus', () => {
    const day = recorded('wanaka'), fc = day.forecast, tz = fc.site.timeZone, ICON_TOPS = { lowTop: 0.8, midTop: 0.4, ofSurface: true } as const;
    const render = (forecast: SiteForecast) => renderMeteogram({
      hours: forecast.hours, axis: forecast.hours.map(h => h.validAt), days: [{ key: day.date, daylight: daylightForDate(forecast, day.date, tz) }], timeZone: tz,
      width: 600, height: 320, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: true, idPrefix: 'w',
    });
    // Cumulus whose middle is above 0.8 of surface pressure (about 1,900 m here), where ICON's middle band starts.
    const towers = fc.hours.filter(h => localDateKey(h.validAt, tz) === day.date && analyzeHourCloudLayers(h, hourSampling(h)).layers.some(l => l.kind !== 'stratiform' && (l.baseM + l.topM) / 2 > 1900));
    expect(towers.length).toBeGreaterThan(2);
    const asIs = render(fc), clear = render(withTops({ ...fc, hours: fc.hours.map(h => ({ ...h, surface: { ...h.surface, cloudCoverMidPercent: 0, cloudCoverHighPercent: 0 } })) }, ICON_TOPS));
    const cumulus = (d: ReturnType<typeof render>, cx: number) => [...svg(d).querySelectorAll('.wg-mg-cloud.is-cumulus')].filter(c => box(c).x0 < cx && box(c).x1 > cx).map(shade);
    const drawn = towers.map(h => cursorX(asIs, h.validAt)).filter(cx => cumulus(asIs, cx).length);
    expect(drawn.length).toBeGreaterThan(2);
    for (const cx of drawn) expect(cumulus(clear, cx)).toEqual(cumulus(asIs, cx));
  });

  it('caps a low layer at the model\'s low cover: a humid layer under cirrus the model keeps clear down low isn\'t drawn', () => {
    const day = recorded('coronet'), fc = day.forecast, tz = fc.site.timeZone;
    const drawn = renderMeteogram({
      hours: fc.hours, axis: fc.hours.map(h => h.validAt), days: [{ key: day.date, daylight: daylightForDate(fc, day.date, tz) }], timeZone: tz,
      width: 600, height: 320, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: true, idPrefix: 'c',
    });
    const clearLow = fc.hours.filter(h => localDateKey(h.validAt, tz) === day.date && h.levels.length && (h.surface.cloudCoverLowPercent ?? 100) < 5 &&
      hourSampling(h).cloudHumidityPercent.some(({ altitudeM, value }) => altitudeM < (h.modelTerrainM ?? 0) + 2000 && value >= 90));
    expect(clearLow.length).toBeGreaterThan(0);
    // The same hours with the model's low cover at its total: the humid layer then draws down to its base.
    const lowFull = renderMeteogram({
      hours: fc.hours.map(h => ({ ...h, surface: { ...h.surface, cloudCoverLowPercent: h.surface.cloudCoverTotalPercent } })), axis: fc.hours.map(h => h.validAt),
      days: [{ key: day.date, daylight: daylightForDate(fc, day.date, tz) }], timeZone: tz,
      width: 600, height: 320, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: true, idPrefix: 'c',
    });
    // At each such hour the lowest shape sits higher: the humid layer isn't drawn.
    const lowestBase = (d: typeof drawn, cx: number) => Math.max(0, ...[...svg(d).querySelectorAll('.wg-mg-cloud:not(.is-cirrus)')].filter(c => box(c).x0 < cx && box(c).x1 > cx).map(c => box(c).y1));
    for (const h of clearLow) {
      const cx = cursorX(drawn, h.validAt);
      expect(lowestBase(drawn, cx)).toBeLessThan(lowestBase(lowFull, cx) - 1);
    }
  });

  it('keeps a low deck at the low fraction even when total cover is higher', () => {
    const day = recorded('wanaka'), fc = day.forecast, tz = fc.site.timeZone;
    const drawn = renderMeteogram({
      hours: fc.hours, axis: fc.hours.map(h => h.validAt), days: [{ key: day.date, daylight: daylightForDate(fc, day.date, tz) }], timeZone: tz,
      width: 600, height: 320, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: true, idPrefix: 'w',
    });
    const h = fc.hours.find(o => o.validAt === '2026-12-09T12:00:00.000Z')!, cx = cursorX(drawn, h.validAt);
    const here = [...svg(drawn).querySelectorAll('.wg-mg-cloud:not(.is-cirrus)')].filter(c => box(c).x0 < cx && box(c).x1 > cx);
    expect(h.surface.cloudCoverTotalPercent! - h.surface.cloudCoverLowPercent!).toBeGreaterThan(20);
    expect(here).toHaveLength(1);
    expect(shade(here[0]!)).toBeCloseTo(0.06 + 0.84 * h.surface.cloudCoverLowPercent! / 100, 2);
  });

  it('keeps the shapes of one hour apart inside the hour, not only at its edges', () => {
    // A shape's outline as points: curves (shoulders) in steps, bump arcs as their chords (they only rise above the top).
    const outline = (d: string) => {
      const pts: [number, number][] = [];
      for (const [, cmd, args] of d.matchAll(/([MLAQ])([^MLAQZ]+)/g)) {
        const n = args!.trim().split(/[\s,]+/).map(Number), last = pts.at(-1)!;
        if (cmd === 'Q') for (let i = 1; i <= 10; i++) { const u = i / 10, v = 1 - u; pts.push([v * v * last[0] + 2 * u * v * n[0]! + u * u * n[2]!, v * v * last[1] + 2 * u * v * n[1]! + u * u * n[3]!]); }
        else pts.push(n.slice(-2) as [number, number]);
      }
      return pts;
    };
    // The height span where a vertical line at x crosses the outline.
    const spanAt = (pts: [number, number][], x: number) => {
      const ys: number[] = [];
      pts.forEach((p, i) => { const q = pts[(i + 1) % pts.length]!; if ((p[0] - x) * (q[0] - x) <= 0 && p[0] !== q[0]) ys.push(p[1] + (q[1] - p[1]) * (x - p[0]) / (q[0] - p[0])); });
      return ys.length ? [Math.min(...ys), Math.max(...ys)] as const : null;
    };
    for (const day of REAL_DAYS.map(({ id }) => recorded(id))) for (const width of [390, 1200]) {
      const fc = day.forecast, tz = fc.site.timeZone, drawn = svg(renderMeteogram({
        hours: fc.hours, axis: fc.hours.map(h => h.validAt), days: [{ key: day.date, daylight: daylightForDate(fc, day.date, tz) }], timeZone: tz,
        width, height: 360, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: false, idPrefix: day.id,
      }));
      const shapes = [...drawn.querySelectorAll('.wg-mg-cloud')].map(c => ({ b: box(c), pts: outline(c.getAttribute('d')!) }));
      for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) {
        const s = shapes[i]!, o = shapes[j]!;
        if (Math.abs(s.b.x0 - o.b.x0) > 0.01) continue;
        for (const fraction of [0.05, 0.25, 0.5, 0.75, 0.95]) {
          const x = s.b.x0 + (s.b.x1 - s.b.x0) * fraction, p = spanAt(s.pts, x), q = spanAt(o.pts, x);
          if (p && q) expect(Math.min(p[1], q[1]) - Math.max(p[0], q[0])).toBeLessThan(1);
        }
      }
    }
  });

  it('omits a humid upper layer when the model lacks high cover', () => {
    const day = recorded('wanaka'), fc = day.forecast, tz = fc.site.timeZone;
    const drawn = renderMeteogram({
      hours: fc.hours, axis: fc.hours.map(h => h.validAt), days: [{ key: day.date, daylight: daylightForDate(fc, day.date, tz) }], timeZone: tz,
      width: 600, height: 320, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: true, idPrefix: 'hi',
    });
    const cx = cursorX(drawn, fc.hours[9]!.validAt), here = [...svg(drawn).querySelectorAll('.wg-mg-cloud')].filter(c => box(c).x0 < cx && box(c).x1 > cx);
    expect(here.filter(c => c.classList.contains('is-cirrus'))).toHaveLength(0);
    expect(here).toHaveLength(1);
    expect(shade(here[0]!)).toBeCloseTo(0.06 + 0.84 * fc.hours[9]!.surface.cloudCoverLowPercent! / 100, 2);
  });

  it('draws layers overlapping in height as one shape', () => {
    const day = recorded('rangitikei'), fc = day.forecast, tz = fc.site.timeZone;
    const drawn = renderMeteogram({
      hours: fc.hours, axis: fc.hours.map(h => h.validAt), days: [{ key: day.date, daylight: daylightForDate(fc, day.date, tz) }], timeZone: tz,
      width: 600, height: 320, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: true, idPrefix: 'm',
    });
    const h = fc.hours.find(o => o.validAt === '2026-12-08T20:00:00.000Z')!, cx = cursorX(drawn, h.validAt);
    const layers = analyzeHourCloudLayers(h, hourSampling(h)).layers.filter(l => l.topM < (h.modelTerrainM ?? 0) + 2000);
    expect(layers.some(l => layers.some(o => o !== l && o.baseM < l.topM && o.baseM >= l.baseM))).toBe(true);
    expect([...svg(drawn).querySelectorAll('.wg-mg-cloud:not(.is-cirrus)')].filter(c => box(c).x0 < cx && box(c).x1 > cx)).toHaveLength(1);
  });

  it('joins each cloud layer to the next hour\'s one to one, at matching height and shade, with no two shapes stacked at an hour edge', () => {
    let joins = 0, bumps = 0, flat = 0, loose = 0;
    for (const day of REAL_DAYS.map(({ id }) => recorded(id))) {
      const fc = day.forecast, tz = fc.site.timeZone, drawn = svg(renderMeteogram({
        hours: fc.hours, axis: fc.hours.map(h => h.validAt), days: [{ key: day.date, daylight: daylightForDate(fc, day.date, tz) }], timeZone: tz,
        width: 600, height: 320, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: false, idPrefix: day.id,
      }));
      // Each shape's left and right edge: the height span of its corners at that x, its shade there, its base at the hour's
      // centre, and whether it is cirrus.
      const sides = [...drawn.querySelectorAll('.wg-mg-cloud')].flatMap(c => {
        const b = box(c), p = corners(c), s = stops(c), base = p.at(-2)![1], cirrus = c.classList.contains('is-cirrus');
        // Bumps only on cumulus.
        if (c.getAttribute('d')!.includes('A')) { bumps++; expect(c.classList.contains('is-cumulus')).toBe(true); }
        const span = (x: number) => { const ys = p.filter(q => Math.abs(q[0] - x) < 0.01).map(q => q[1]); return [Math.min(...ys), Math.max(...ys)]; };
        return [{ side: 'left', x: b.x0, span: span(b.x0), op: s[0]!, base, cirrus, joined: false }, { side: 'right', x: b.x1, span: span(b.x1), op: s[2]!, base, cirrus, joined: false }];
      });
      for (const e of sides) for (const f of sides) {
        if (e === f || Math.abs(e.x - f.x) > 0.01) continue;
        const overlap = Math.min(e.span[1]!, f.span[1]!) - Math.max(e.span[0]!, f.span[0]!);
        if (e.side === f.side) expect(overlap).toBeLessThan(0.02);
        else if (e.side === 'right' && Math.abs(e.span[0]! - f.span[0]!) < 0.02 && Math.abs(e.span[1]! - f.span[1]!) < 0.02) {
          joins++;
          e.joined = f.joined = true;
          expect(f.op).toBeCloseTo(e.op, 2);
          expect(f.cirrus).toBe(e.cirrus);
        }
      }
      // An edge that joins nothing tapers its top only: its base stays at cloudbase, unless it gives way to a shape below.
      for (const e of sides) if (!e.joined) { loose++; expect(e.span[1]).toBeLessThan(e.base + 0.01); if (Math.abs(e.span[1]! - e.base) < 0.01) flat++; }
    }
    expect(joins).toBeGreaterThan(20);
    expect(bumps).toBeGreaterThan(5);
    expect(flat).toBeGreaterThan(loose * 0.8);
  });

  it('names the freezing level at the ground when the column is freezing all the way up', () => {
    const fc = forecast(() => ({ temperatureC: -3 }));
    const drawn = draw({ ...fc, hours: fc.hours.map(hour => ({ ...hour, modelTerrainM: 600, levels: hour.levels.map(l => ({ ...l, temperatureC: -40 })) })) });
    expect(drawn.readout(at(13))).toMatch(/freezing level 600 m/);
  });


  it('fits the wind scale to light wind', () => {
    const labels = [...svg(draw(forecast(() => ({ windSpeedMps: 2, windGustMps: 2 })))).querySelectorAll('.wg-mg-label')].map(t => t.textContent);
    expect(labels).toContain('15');
    expect(labels.some(t => t === '25' || t === '30')).toBe(false);
  });

  it('gives 3-hourly hours 3-hour spans and leaves a failed hour a gap', () => {
    const threeHourly = base.hours.filter((_, h) => h % 3 === 0 && h !== 12);
    const fc = { ...base, hours: threeHourly.map(hour => ({ ...hour, surface: { ...hour.surface, precipitationMmHr: 1 } })) };
    const drawn = draw(fc, { axis: threeHourly.map(hour => hour.validAt) }), x = (h: number) => cursorX(drawn, at(h));
    const bars = [...svg(drawn).querySelectorAll('.wg-mg-rain')].map(r => [Number(r.getAttribute('x')), Number(r.getAttribute('x')) + Number(r.getAttribute('width'))]);
    const mid = (x(9) + x(15)) / 2;
    expect(bars.some(([a, b]) => a! < mid && b! > mid)).toBe(false);
    expect(svg(drawn).querySelector('.wg-mg-wind')!.getAttribute('d')!.match(/M/g)).toHaveLength(2);
  });

  it('pills the cursor hour and reads temperature, rain, cloud, wind and gusts', () => {
    const drawn = draw(forecast(() => ({ temperatureC: 21, dewPointC: 9, precipitationMmHr: 0.4, cloudCoverTotalPercent: 60, windSpeedMps: 5, windGustMps: 9, windDirectionDeg: 315 })));
    const layer = parse(drawn.cursor(at(13)));
    expect(layer.querySelector('.wg-mg-pill-label')!.textContent).toMatch(/^\w{3} 13:00$/);
    expect([...layer.querySelectorAll('.wg-mg-val')].map(t => t.textContent)).toEqual(['21°', '0.4 mm/h', 'NW 18 G33']);
    expect(drawn.readout(at(13))).toMatch(/^\w{3} 13:00, temperature 21 °C, dew point 9 °C, precipitation 0.4 mm\/h, cloud 60%, freezing level [\d,]+ m, QNH \d{3,4} hPa, wind NW 18 km\/h, gusts 33 km\/h$/);
  });

  it('spans several days: narrow days shorten their names and keep one symbol each', () => {
    const shift = (hour: PublishedForecastHour, d: number) => ({ ...hour, validAt: new Date(Date.parse(hour.validAt) + d * 86_400_000).toISOString() });
    const hours = [0, 1, 2, 3, 4, 5, 6].flatMap(d => base.hours.map(hour => shift(hour, d)));
    const keys = [...new Set(hours.map(hour => localDateKey(hour.validAt, timeZone)))];
    const fc = { ...base, hours: hours.slice(0, -18) }, last = fc.hours.at(-1)!.validAt;
    const days = keys.map(key => ({ key, daylight: daylightForDate(fc, key, timeZone) }));
    const narrow = draw(fc, { axis: fc.hours.map(hour => hour.validAt), days, width: 260 });
    const heads = [...svg(narrow).querySelectorAll('.wg-mg-head')].map(t => t.textContent);
    expect(heads.every(name => /^((M|W|F|Sa|Su|Tu|Th)?\d+)$/.test(name!))).toBe(true);
    // Too tight for 6 h slots: a symbol each midday.
    expect(svg(narrow).querySelectorAll('.wg-mg-symbol').length).toBeLessThanOrEqual(heads.length);
    expect(svg(narrow).querySelector('.wg-mg-hour')).toBeNull();
    expect(heads.length).toBe(keys.length);
    expect(narrow.hours.at(-1)).toBe(last);
  });

  it('draws a day without sun times (polar) as day', () => {
    const drawn = draw(forecast(), { days: [{ key: day, daylight: null }] });
    expect(svg(drawn).querySelectorAll('.wg-mg-night')).toHaveLength(0);
    expect(drawn.hours).toHaveLength(24);
  });

  it('keys every mark and prefixes its ids', () => {
    const metric = meteogramKeyMarkup({ gust: 'hourMax', precipitation: 'windowMeanRate' }, 'metric', false, 'paper');
    expect(metric).toMatch(/>Air<.*>Cloud and rain<.*>Wind \(km\/h\)<.*>Night</);
    expect(metric).toContain('Gust, hour max');
    expect(metric).toContain('Precipitation, interval mean, mm/h');
    // Swatches carry the Meteogram's view class and the chart theme; wind tiers as on the Windgram, never in knots.
    expect(new Set(metric.match(/class="windgram wg-meteogram" data-wg-theme="[a-z]+"/g))).toEqual(new Set(['class="windgram wg-meteogram" data-wg-theme="paper"']));
    for (const range of ['>Calm<', '>&lt; 23<', '>23–32<', '>88+<']) expect(metric).toContain(range);
    expect(metric).not.toMatch(/\bkt\b/);
    const imperial = meteogramKeyMarkup({ gust: null, precipitation: null }, 'imperial', true, 'navy');
    expect(imperial).toContain('Precipitation, in/h');
    expect(imperial).toContain('>Wind (mph)<');
    expect(draw(forecast(), { idPrefix: 'p7' }).svg).toContain('id="p7-mg-clip"');
  });

  it('carries precip interval windows and outlook means into the cursor and readout (#587)', () => {
    const fc = {
      ...base,
      hours: base.hours.map((hour, i) => ({
        ...hour,
        ...(i === 12 ? { precipWindowH: 1 } : i === 13 ? { precipWindowH: 3, outlook: true } : {}),
        surface: {
          ...hour.surface,
          temperatureC: i === 12 ? -3 : 14,
          precipitationMmHr: i === 12 ? 2.0 : i === 13 ? 3.0 : 0,
        },
      })),
    };
    const drawn = draw(fc), hour = precipIntervalDetail(2, 1, undefined, 'metric')!, outlook = precipIntervalDetail(3, 3, true, 'metric')!;
    expect(parse(drawn.cursor(at(12))).querySelector('.wg-mg-val-rain')!.textContent).toContain(hour.compactWindow);
    expect(drawn.readout(at(12))).toContain(hour.windowTag);
    expect(parse(drawn.cursor(at(13))).querySelector('.wg-mg-val-rain')!.textContent).toContain(outlook.compactWindow);
    expect(drawn.readout(at(13))).toContain(outlook.windowTag);
    const narrow = draw(fc, { width: 320, system: 'imperial' });
    expect(parse(narrow.cursor(at(13))).querySelector('.wg-mg-val-rain')!.textContent).toBe('0.12 in/h · 3h outlook');
    expect(narrow.readout(at(13))).toContain('0.35 in');
  });

  it('draws rain bars over the hours the rain fell in, skips 00:00, and covers the pre-midnight stretch (#1942)', () => {
    const ref = draw(forecast()), x = (h: number) => cursorX(ref, at(h));
    const barEdges = (drawn: ReturnType<typeof draw>) => [...svg(drawn).querySelectorAll('.wg-mg-rain')].map(r => {
      const left = Number(r.getAttribute('x'));
      return [left, left + Number(r.getAttribute('width'))] as const;
    });
    const rainAt15 = (hours: readonly PublishedForecastHour[], precipWindowH?: number): SiteForecast => ({
      ...base,
      hours: hours.map(hour => ({
        ...hour,
        ...(hour.validAt === at(15) && precipWindowH !== undefined ? { precipWindowH } : {}),
        surface: { ...hour.surface, precipitationMmHr: hour.validAt === at(15) ? 2 : 0 },
      })),
    });

    // Hourly axis: rain valid at 15:00 fell 14:00-15:00.
    const hourly = barEdges(draw(rainAt15(base.hours)));
    expect(hourly).toHaveLength(1);
    expect(Math.abs(hourly[0]![0] - x(14))).toBeLessThanOrEqual(1);
    expect(Math.abs(hourly[0]![1] - x(15))).toBeLessThanOrEqual(1);

    // precipWindowH: 3 on an hourly axis: rain fell 12:00-15:00.
    const window3 = barEdges(draw(rainAt15(base.hours, 3)));
    expect(window3).toHaveLength(1);
    expect(Math.abs(window3[0]![0] - x(12))).toBeLessThanOrEqual(1);
    expect(Math.abs(window3[0]![1] - x(15))).toBeLessThanOrEqual(1);

    // 3-hourly axis with precipWindowH: 3 (and without a window): rain fell 12:00-15:00.
    const threeHourly = base.hours.filter((_, h) => h % 3 === 0);
    const threeAxis = threeHourly.map(hour => hour.validAt);
    for (const w of [undefined, 3] as const) {
      const bars = barEdges(draw(rainAt15(threeHourly, w), { axis: threeAxis }));
      expect(bars).toHaveLength(1);
      expect(Math.abs(bars[0]![0] - x(12))).toBeLessThanOrEqual(1);
      expect(Math.abs(bars[0]![1] - x(15))).toBeLessThanOrEqual(1);
    }

    // 3-hourly axis with precipWindowH: 1: rain fell 14:00-15:00.
    const threeWindow1 = barEdges(draw(rainAt15(threeHourly, 1), { axis: threeAxis }));
    expect(threeWindow1).toHaveLength(1);
    expect(Math.abs(threeWindow1[0]![0] - x(14))).toBeLessThanOrEqual(1);
    expect(Math.abs(threeWindow1[0]![1] - x(15))).toBeLessThanOrEqual(1);

    // Unread hours: with a 1 h window on a 3-hourly axis the two hours before each window are hatched, not dry; a full window leaves none.
    const unread = (drawn: ReturnType<typeof draw>) => [...svg(drawn).querySelectorAll('.wg-mg-unread')].map(r => {
      const left = Number(r.getAttribute('x'));
      return [left, left + Number(r.getAttribute('width'))] as const;
    });
    const tail = threeHourly.map(hour => ({ ...hour, precipWindowH: 1, surface: { ...hour.surface, precipitationMmHr: 0 } }));
    const gaps = unread(draw({ ...base, hours: tail }, { axis: threeAxis }));
    expect(gaps).toHaveLength(threeHourly.length - 1);
    expect(Math.abs(gaps[4]![0] - x(12))).toBeLessThanOrEqual(1);
    expect(Math.abs(gaps[4]![1] - x(14))).toBeLessThanOrEqual(1);
    for (const w of [undefined, 3] as const) expect(unread(draw(rainAt15(threeHourly, w), { axis: threeAxis }))).toEqual([]);
    expect(unread(draw(rainAt15(base.hours, 3)))).toEqual([]);

    // 00:00 belongs to the day before: skip its bar (no sliver at the left edge) and rain axis label.
    const midnightOnly = draw(forecast(h => ({ precipitationMmHr: h === 0 ? 3 : 0 })));
    expect(barEdges(midnightOnly)).toHaveLength(0);
    expect(svg(midnightOnly).querySelector('.wg-mg-rain-label')).toBeNull();

    // Stretch before midnight: next day's 00:00 passed in hours draws over 23:00-24:00 (hourly) and 21:00-24:00 (3-hourly).
    const nextMidnight: PublishedForecastHour = {
      ...base.hours[0]!,
      validAt: new Date(Date.parse(base.hours[23]!.validAt) + 3_600_000).toISOString(),
      precipWindowH: 1,
      surface: { ...base.hours[0]!.surface, precipitationMmHr: 2.5 },
    };
    const dryDay = forecast(() => ({ precipitationMmHr: 0 }));
    const x24 = x(23) + (x(23) - x(22));
    const nextBars = barEdges(draw({ ...dryDay, hours: [...dryDay.hours, nextMidnight] }));
    expect(nextBars).toHaveLength(1);
    expect(Math.abs(nextBars[0]![0] - x(23))).toBeLessThanOrEqual(1);
    expect(Math.abs(nextBars[0]![1] - x24)).toBeLessThanOrEqual(1);

    const nextThree = barEdges(draw(
      { ...dryDay, hours: [...threeHourly.map(h => ({ ...h, surface: { ...h.surface, precipitationMmHr: 0 } })), { ...nextMidnight, precipWindowH: 3 }] },
      { axis: threeAxis },
    ));
    expect(nextThree).toHaveLength(1);
    expect(Math.abs(nextThree[0]![0] - x(21))).toBeLessThanOrEqual(1);
    expect(Math.abs(nextThree[0]![1] - x24)).toBeLessThanOrEqual(1);

    // Non-finite precipitation never emits NaN geometry or poisons valid rain bars on other hours.
    const nanOnly = draw(forecast(h => ({ precipitationMmHr: h === 12 ? Number.NaN : h === 13 ? Number.POSITIVE_INFINITY : 0 })));
    expect(barEdges(nanOnly)).toHaveLength(0);
    expect(svg(nanOnly).querySelector('.wg-mg-rain-label')).toBeNull();
    const nanWithRain = draw(forecast(h => ({ precipitationMmHr: h === 12 ? Number.NaN : h === 15 ? 2 : 0 })));
    const nanRainRects = [...svg(nanWithRain).querySelectorAll('.wg-mg-rain')];
    expect(nanRainRects).toHaveLength(1);
    expect(Number.isFinite(Number(nanRainRects[0]!.getAttribute('y')))).toBe(true);
    expect(Number.isFinite(Number(nanRainRects[0]!.getAttribute('height')))).toBe(true);

    // Instantaneous precipWindowH: 0 stays centred on the valid time [h.a, h.b].
    const instant = barEdges(draw(rainAt15(base.hours, 0)));
    expect(instant).toHaveLength(1);
    const halfHourPx = (x(15) - x(14)) / 2;
    expect(Math.abs(instant[0]![0] - (x(15) - halfHourPx))).toBeLessThanOrEqual(1);
    expect(Math.abs(instant[0]![1] - (x(15) + halfHourPx))).toBeLessThanOrEqual(1);

    // Post-midnight gap (00:00 unloaded, 03:00 loaded): 03:00's 1 h window does not spill into the current day.
    const next03: PublishedForecastHour = {
      ...nextMidnight,
      validAt: new Date(Date.parse(base.hours[23]!.validAt) + 4 * 3_600_000).toISOString(),
      precipWindowH: undefined,
    };
    expect(barEdges(draw({ ...dryDay, hours: [...dryDay.hours, next03] }))).toHaveLength(0);
  });

  it("prints the air at the launch, as the Windgram does, and keeps the model's freezing level (#1994)", () => {
    const { forecast } = recorded('wanaka'), base = fixtureProfileBuild({ frameHours: forecast.hours.map((_, i) => 10 + i) });
    const pinned = { ...base, manifest: { ...base.manifest, model: forecast.model } } as PinnedBuild;
    const frames = forecast.hours.map((hour, i) => frameOf(hour, pinned.manifest.frames[i]!)), tz = forecast.site.timeZone;
    const { hours } = forecastOf(pinned, point, frames, { timeZone: tz }), date = localDateKey(hours[12]!.validAt, tz);
    const view = createPointView(pinned, point, tz, Date.parse(hours[0]!.validAt))({
      loaded: new Map(frames.map(frame => [frame.id, frame])), isSettled: () => true, loading: false, hours, units: 'metric', airspace: [],
      launch: { name: 'Wanaka', altitude: forecast.hours[0]!.fineTerrainM! }, relief: null, above: false, bestDay: null, changes: new Map(), shown: [date, date],
    });
    const at = (siteM?: number) => renderMeteogram({
      hours, axis: hours.map(h => h.validAt), days: [{ key: date, daylight: daylightForDate({ ...forecast, hours }, date, tz) }], timeZone: tz,
      width: 600, height: 360, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: true, idPrefix: 'air', siteM,
    });
    const site = view.spot.alt, drawn = at(site), model = at();
    const air = (validAt: string) => view.hourAt(view.timeOf(validAt))!;
    const shown = hours.filter(h => drawn.hours.includes(h.validAt)), daytime = shown.filter(h => air(h.validAt).hour >= 9 && air(h.validAt).hour <= 18);
    expect(daytime.length).toBeGreaterThan(8);
    expect(site).toBeLessThan(daytime[0]!.modelTerrainM! - 400);
    // Every hour, night too, reads as the Windgram's values line at the launch: temperature and dew point.
    for (const hour of shown) {
      const { temp, dew } = groundAir(air(hour.validAt), site);
      const readout = drawn.readout(hour.validAt);
      expect(readout, hour.validAt).toContain(`temperature ${Math.round(temp!)} °C at launch`);
      expect(readout, hour.validAt).toContain(`dew point ${Math.round(dew!)} °C`);
    }
    // By day the mixed air below the model's ground warms the launch above the model's 2 m value.
    for (const hour of daytime) expect(groundAir(air(hour.validAt), site).temp!, hour.validAt).toBeGreaterThan(hour.surface.temperatureC! + 2);
    expect(model.readout(shown[0]!.validAt)).not.toContain('at launch');
    // More than 1,000 m below the model's ground the air at launch is unknown: no temperature or dew point, and no curve.
    const deep = at(shown[0]!.modelTerrainM! - 1100);
    expect(deep.readout(shown[0]!.validAt)).not.toMatch(/temperature|dew point/);
    expect(svg(deep).querySelector('.wg-mg-dew')).toBeNull();
    // Without the model's ground the values stay the model's, and are not called the launch's.
    const groundless = renderMeteogram({
      hours: hours.map(h => ({ ...h, modelTerrainM: null })), axis: hours.map(h => h.validAt), days: [{ key: date, daylight: daylightForDate({ ...forecast, hours }, date, tz) }],
      timeZone: tz, width: 600, height: 360, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: true, idPrefix: 'air', siteM: site,
    });
    expect(groundless.readout(shown[0]!.validAt)).toContain(`temperature ${Math.round(shown[0]!.surface.temperatureC!)} °C`);
    expect(groundless.readout(shown[0]!.validAt)).not.toContain('at launch');
    const freezing = (m: ReturnType<typeof at>) => svg(m).querySelector('.wg-mg-freezing-level')!.getAttribute('d');
    expect(freezing(drawn)).toBe(freezing(model));
  });

  it('judges rain, sleet or snow in the air at the launch, and keeps the model\'s where that is unknown (#2381)', () => {
    const { forecast } = recorded('wanaka'), base = fixtureProfileBuild({ frameHours: forecast.hours.map((_, i) => 10 + i) });
    const pinned = { ...base, manifest: { ...base.manifest, model: forecast.model } } as PinnedBuild;
    const frames = forecast.hours.map((hour, i) => frameOf(hour, pinned.manifest.frames[i]!)), tz = forecast.site.timeZone;
    const { hours: real } = forecastOf(pinned, point, frames, { timeZone: tz }), date = localDateKey(real[12]!.validAt, tz);
    // The recorded day 7 °C colder: snow and sleet at the model's ground, 437 m above the launch.
    const cold = (t: number | null) => (t === null ? null : t - 7);
    const hours = real.map((h, i) => ({
      ...h,
      surface: { ...h.surface, precipitationMmHr: forecast.hours[i]!.surface.precipitationMmHr, temperatureC: cold(h.surface.temperatureC), dewPointC: cold(h.surface.dewPointC) },
      levels: h.levels.map(l => ({ ...l, temperatureC: cold(l.temperatureC), dewPointC: cold(l.dewPointC) })),
    }));
    const at = (siteM?: number) => renderMeteogram({
      hours, axis: hours.map(h => h.validAt), days: [{ key: date, daylight: daylightForDate({ ...forecast, hours }, date, tz) }], timeZone: tz,
      width: 1100, height: 360, system: 'metric', theme: 'paper', frame: () => pointFrame({}), build, southernHemisphere: true, idPrefix: 'air', siteM,
    });
    const ground = hours[0]!.modelTerrainM!, site = forecast.hours[0]!.fineTerrainM!, drawn = at(site), model = at();
    const symbols = (m: ReturnType<typeof at>) => [...svg(m).querySelectorAll('.wg-mg-symbol')].map(g => g.getAttribute('data-sky'));
    const frozen = (m: ReturnType<typeof at>, validAt: string) => /snow|sleet/.test(m.readout(validAt));
    const wet = hours.filter(h => (h.surface.precipitationMmHr ?? 0) >= 0.1 && drawn.hours.includes(h.validAt));
    // Wherever the model's ground reads snow or sleet and the launch reads 9 °C or more (rain whatever the humidity from 8 °C), it rains.
    const launchC = (validAt: string) => Number(/temperature (-?\d+) °C at launch/.exec(drawn.readout(validAt))![1]);
    const warm = wet.filter(h => frozen(model, h.validAt) && launchC(h.validAt) >= 9);
    expect(warm.length).toBeGreaterThan(1);
    for (const h of warm) expect(frozen(drawn, h.validAt), h.validAt).toBe(false);
    const frozenSky = (sky: string | null) => /snow|sleet/.test(sky ?? '');
    expect([symbols(model).slice(-3).every(frozenSky), symbols(drawn).slice(-3).some(frozenSky)]).toEqual([true, false]);
    // Where the launch is as cold as the model's ground, it still snows.
    expect(wet.some(h => frozen(drawn, h.validAt))).toBe(true);
    // A launch at the model's ground, or one whose air is unknown, keeps today's symbols.
    for (const same of [at(ground), at(ground - 1100)]) expect(symbols(same)).toEqual(symbols(model));
  });
});
