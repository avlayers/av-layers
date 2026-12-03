import { describe, expect, it } from 'vitest';
import {
  decodeStarReason, finishStarRating, rainHazard, rateStarColumn, shownStars, starReasonCode, storedStars,
  STAR_FLAG_STORM, STAR_FLAG_UNSTABLE, STAR_FLAG_WET, type StarModel, type StarRatingInput
} from './star-rating.js';

const kmh = (x: number) => x / 3.6;
const GROUND = 500;
const PARAMETERISED: StarModel = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0 };
const RESOLVING: StarModel = { ...PARAMETERISED, convectionResolving: true };

interface Case { w: number; h: number; cuPot: number; odPot?: number; rhTop?: number; wair?: number; w10?: number; g10?: number | null;
  wlow?: number; climb?: number; crest?: number; relief?: number; cape?: number | null; low?: number; daylight?: boolean }
/** A column whose usable height is `h` above model ground: the cloud limit sits there under a deep dry top. */
function input(c: Case): StarRatingInput {
  const top = GROUND + 3000;
  return {
    daylight: c.daylight ?? true, terrainM: GROUND, reliefM: c.relief ?? 0,
    thermalTopM: top, thermalVelocityMps: c.w, effectiveCloudLimitM: GROUND + c.h,
    surfaceLclM: top - c.cuPot, mixedLayerLclM: top - (c.odPot ?? -300), saturatedLayerM: null,
    thermalTopRhPercent: c.rhTop ?? 60, surfacePressureHpa: 950,
    wind10mMps: kmh(c.w10 ?? 10), gust10mMps: c.g10 === null ? null : kmh(c.g10 ?? 18), blMeanWindMps: kmh(c.wair ?? 12), cloudBaseWindMps: kmh(c.wair ?? 12),
    crestWindMps: kmh(c.crest ?? 0), lowWindMps: kmh(c.wlow ?? 0), climbWindMps: c.climb === undefined ? null : kmh(c.climb), capeJkg: c.cape === undefined ? 150 : c.cape, lowCloudPercent: c.low ?? 10
  };
}
const rate = (c: Case, rain: number | null = 0, model = PARAMETERISED, near: 0 | 1 | 2 = 0) =>
  finishStarRating(rateStarColumn(input(c), model), rain, near);

describe('star rating worked examples', () => {
  it('rates a cumulus day by its usable height', () => {
    const r = rate({ w: 2.4, h: 1500, cuPot: 400 });
    expect(r).toMatchObject({ status: 'valid', stars: 3.85, factor: 'height' });
    expect(shownStars(r.stars!)).toBe(3.5);
  });
  it('caps strong wind through the climb and removes convective gust', () => {
    expect(rate({ w: 2.8, h: 1900, cuPot: -200, wair: 27, w10: 15, g10: 30 })).toMatchObject({ stars: 1.9, factor: 'wind-aloft' });
  });
  it('lets storms cap a good day and flags unstable air', () => {
    const r = rate({ w: 2.6, h: 1400, cuPot: 300, odPot: 100, rhTop: 88, cape: 900 });
    expect(r).toMatchObject({ stars: 1.35, factor: 'storms' });
    expect(r.flags & STAR_FLAG_UNSTABLE).toBe(STAR_FLAG_UNSTABLE);
  });
  it('caps rain by model class', () => {
    expect(rate({ w: 2.4, h: 1500, cuPot: 400 }, 0.7)).toMatchObject({ stars: 1.6, factor: 'rain' });
    const resolving = rate({ w: 2.4, h: 1500, cuPot: 400 }, 0.7, RESOLVING);
    expect(resolving).toMatchObject({ stars: 1, factor: 'rain' });
    expect(resolving.flags & STAR_FLAG_WET).toBe(STAR_FLAG_WET);
  });
  it('makes steady rain, storms and showers hazards', () => {
    expect(rate({ w: 2.4, h: 1500, cuPot: 400 }, 1.2)).toMatchObject({ status: 'hazard', stars: 0, factor: 'rain' });
    const storm = rate({ w: 2.4, h: 1500, cuPot: 400, cape: 1400 }, 0.4);
    expect(storm).toMatchObject({ status: 'hazard', factor: 'storm' });
    expect(storm.flags & STAR_FLAG_STORM).toBe(STAR_FLAG_STORM);
    expect(rate({ w: 2.4, h: 1500, cuPot: -400, cape: 500 }, 0.6)).toMatchObject({ status: 'hazard', factor: 'showers' });
  });
  it('lowers the gale hazard with relief', () => {
    const flat = rate({ w: 2.2, h: 1300, cuPot: -400, wair: 40 });
    expect(flat).toMatchObject({ status: 'valid', stars: 0.5, factor: 'wind-aloft' });
    expect(rate({ w: 2.2, h: 1300, cuPot: -400, wair: 40, relief: 500 })).toMatchObject({ status: 'hazard', factor: 'wind-aloft' });
    expect(rate({ w: 2.2, h: 1300, cuPot: -400, wair: 40, relief: 300 })).toMatchObject({ status: 'valid', stars: 0.5 });
  });
  it('rates strong wind near the ground', () => {
    expect(rate({ w: 2.4, h: 1500, cuPot: 400, wair: 22, wlow: 40 })).toMatchObject({ stars: 0.5, factor: 'wind-low' });
    expect(rate({ w: 0, h: 0, cuPot: -400, wlow: 50 })).toMatchObject({ status: 'hazard', factor: 'wind-low' });
  });
  it('holds back very strong thermals', () => {
    expect(rate({ w: 4.6, h: 3000, cuPot: -400, wair: 15 })).toMatchObject({ stars: 3.5, factor: 'strong-thermals' });
  });
  it('never rates a column higher for a missing gust', () => {
    const day = { w: 3, h: 2200, cuPot: 300 };
    expect(rate({ ...day, g10: 50 })).toMatchObject({ status: 'hazard', factor: 'gusts' });
    expect(rate({ ...day, g10: null })).toMatchObject({ status: 'valid', stars: 3, factor: 'hazard-data-missing' });
    expect(rate(day).stars).toBeGreaterThan(3);
  });
  it('counts a jet inside the climb as wind through it', () => {
    const day = { w: 3, h: 2200, cuPot: 300 };
    expect(rate({ ...day, climb: 30 })).toMatchObject({ factor: 'wind-aloft' });
    expect(rate({ ...day, climb: 30 }).stars).toBeLessThan(rate(day).stars!);
    expect(rate({ ...day, climb: 72 })).toMatchObject({ status: 'hazard', factor: 'wind-aloft' });
  });
  it('makes interval-maximum gusts a hazard after the window support', () => {
    const icon = { ...PARAMETERISED, gustWindowH: 1 };
    expect(rate({ w: 3, h: 1500, cuPot: 400, g10: 55 }, 0, icon)).toMatchObject({ status: 'hazard', factor: 'gusts' });
  });
  it('caps blue but unstable air', () => {
    const r = rate({ w: 2.6, h: 1700, cuPot: -400, cape: 1300 });
    expect(r.factor).toBe('storms');
    expect(r.stars).toBeCloseTo(3.4, 5);
  });
  it('caps a storm ring and makes the dilation a hazard', () => {
    expect(rate({ w: 2.4, h: 1500, cuPot: 400 }, 0, PARAMETERISED, 1)).toMatchObject({ stars: 1, factor: 'storm-nearby' });
    expect(rate({ w: 2.4, h: 1500, cuPot: 400 }, 0, PARAMETERISED, 2)).toMatchObject({ status: 'hazard', factor: 'storm-nearby' });
  });
});

describe('star rating states', () => {
  it('evaluates no hazard at night', () => {
    expect(rate({ w: 0, h: 0, cuPot: -400, wlow: 80, cape: 3000, daylight: false }, 5)).toEqual({ status: 'valid', stars: 0, factor: 'night', flags: 0 });
  });
  it('is unavailable without core inputs', () => {
    const column = rateStarColumn({ ...input({ w: 2, h: 1000, cuPot: 0 }), thermalVelocityMps: null }, PARAMETERISED);
    expect(finishStarRating(column, 0, 0)).toMatchObject({ status: 'unavailable', stars: null });
  });
  it('caps at 3 stars without rain or CAPE', () => {
    expect(rate({ w: 3.4, h: 2400, cuPot: 400 }, null)).toMatchObject({ stars: 3, factor: 'hazard-data-missing' });
    expect(rate({ w: 3.4, h: 2400, cuPot: 400, cape: null })).toMatchObject({ stars: 3, factor: 'hazard-data-missing' });
    expect(rainHazard(rateStarColumn(input({ w: 3, h: 2000, cuPot: 400 }), PARAMETERISED), null)).toBeNull();
  });
  it('names quality, never a cap at 5, on a 5 star hour', () => {
    expect(rate({ w: 3.4, h: 2400, cuPot: 400, wair: 10, g10: 15 })).toMatchObject({ stars: 5, factor: 'climb' });
  });
  it('shows half a star for any rated daytime thermal hour', () => {
    expect(rate({ w: 1, h: 300, cuPot: -400 }).stars).toBe(0.5);
  });
  it('separates no thermals from cloud too low', () => {
    expect(rate({ w: 0, h: 0, cuPot: -400 })).toMatchObject({ status: 'valid', stars: 0, factor: 'no-thermals' });
    expect(rate({ w: 2, h: 0, cuPot: 400 })).toMatchObject({ stars: 0, factor: 'cloud-too-low' });
  });
  it('packs reasons with flags', () => {
    const r = rate({ w: 2.4, h: 1500, cuPot: 400 }, 0, PARAMETERISED, 1);
    expect(decodeStarReason(starReasonCode(r)!)).toEqual({ factor: 'storm-nearby', flags: STAR_FLAG_STORM });
  });
  it('stores exact steps that never round above a cap', () => {
    expect(storedStars(3.49)).toBe(3.45);
    expect(shownStars(storedStars(3.49))).toBe(3);
    expect(storedStars(1.9)).toBe(1.9);
  });
});

describe('star rating monotonicity', () => {
  const base: Case = { w: 2.4, h: 1500, cuPot: 200, odPot: -100, rhTop: 82, wair: 18, g10: 26, cape: 500, low: 50 };
  const value = (c: Case, rain = 0.15) => { const r = rate(c, rain); return r.status === 'hazard' ? 0 : r.stars!; };
  const worse: [keyof Case, number[]][] = [['wair', [10, 20, 30, 40, 50]], ['g10', [20, 30, 40, 50]], ['cape', [0, 400, 800, 1600, 3000]],
    ['rhTop', [60, 85, 95]], ['odPot', [-400, -100, 100, 400]], ['wlow', [0, 20, 35, 50]], ['relief', [0, 250, 500]], ['low', [0, 70, 100]]];
  for (const [key, steps] of worse) it(`never rises with ${key}`, () => {
    const values = steps.map(x => value({ ...base, [key]: x }));
    for (let i = 1; i < values.length; i++) expect(values[i]).toBeLessThanOrEqual(values[i - 1]!);
  });
  it('never rises with rain', () => {
    const values = [0, 0.1, 0.3, 0.6, 1, 2].map(rain => value(base, rain));
    for (let i = 1; i < values.length; i++) expect(values[i]).toBeLessThanOrEqual(values[i - 1]!);
  });
  it('never falls with climb below the strong-thermal limit or with height', () => {
    const climb = [1, 1.5, 2, 2.5, 3, 3.5].map(w => value({ ...base, w, wair: 10, g10: 15 }));
    const height = [300, 800, 1500, 2500].map(h => value({ ...base, h, wair: 10, g10: 15 }));
    for (const values of [climb, height]) for (let i = 1; i < values.length; i++) expect(values[i]).toBeGreaterThanOrEqual(values[i - 1]!);
  });
});
