import { describe, expect, it, vi } from 'vitest';
import {
  decodeStarReason, finishStarRating, gustWindowExcessKmh, STAR_CHECK_BOUNDARY_INCOMPLETE, STAR_CHECK_GUSTS, STAR_CHECK_HAZARD_INPUT_MISSING, STAR_CHECK_LOW_CLOUD, STAR_CHECK_WIND_ALOFT, STAR_CHECK_WIND_LOW, STAR_CHECK_WIND_PROFILE_MISSING, rainHazard, rateStarColumn, rateStarColumnWithLimits, shownStars, starLiftTopM, starReasonCode, storedStars, stormBolt,
  STAR_FLAG_STORM, STAR_FLAG_UNSTABLE, STAR_FLAG_WET, type StarModel, type StarRatingInput
} from './star-rating.js';

const kmh = (x: number) => x / 3.6;
const GROUND = 500;
const PARAMETERISED: StarModel = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
const RESOLVING: StarModel = { ...PARAMETERISED, convectionResolving: true };

/** Winds in km/h: `wair` clear of the terrain where the pilot climbs, `near` at ridge level. */
interface Case { w: number; h: number; cuPot: number; odPot?: number; rhTop?: number; wair?: number; w10?: number; g10?: number | null;
  wlow?: number; near?: number; relief?: number; ridge?: number; cape?: number | null; low?: number; daylight?: boolean }
/** A column whose usable height is `h` above model ground: the cloud limit sits there under a deep dry top. */
function input(c: Case): StarRatingInput {
  const top = GROUND + 3000;
  return {
    daylight: c.daylight ?? true, terrainM: GROUND, reliefM: c.relief ?? 0, ridgeM: GROUND + (c.ridge ?? 0),
    thermalTopM: top, thermalVelocityMps: c.w, effectiveCloudLimitM: GROUND + c.h,
    surfaceLclM: top - c.cuPot, mixedLayerLclM: top - (c.odPot ?? -300), saturatedLayerM: null,
    thermalTopRhPercent: c.rhTop ?? 60, surfacePressureHpa: 950,
    wind10mMps: kmh(c.w10 ?? 10), gust10mMps: c.g10 === null ? null : kmh(c.g10 ?? 18), blMeanWindMps: kmh(c.wair ?? 12),
    lowWindMps: kmh(c.wlow ?? 0), nearWindMps: c.near === undefined ? 0 : kmh(c.near),
    clearWindMps: kmh(c.wair ?? 12), capeJkg: c.cape === undefined ? 150 : c.cape, lowCloudPercent: c.low ?? 10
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
  it('rates height above model terrain raised, with relief, half way to the ridges, and lift at all above model terrain', () => {
    const day = { w: 2.4, h: 1500, cuPot: 400 }, hills = { ...day, relief: 400 };
    expect(rate({ ...hills, ridge: 1000 })).toMatchObject({ stars: rate({ ...hills, h: 1000 }).stars, factor: 'height' });
    expect(rate({ ...day, ridge: 1000 }).stars).toBe(rate(day).stars);
    expect(rate({ ...day, ridge: 1000, relief: 300 }).stars).toBe(rate({ ...day, h: 1250, relief: 300 }).stars);
    // Lift below half way to the ridges still rates, held down by height: 400 m and 300 m tops rate alike.
    const low = rate({ ...hills, h: 400, ridge: 1000 });
    expect(low).toMatchObject({ status: 'valid', stars: rate({ ...hills, h: 300, ridge: 1000 }).stars, factor: 'height' });
    expect(low.stars).toBeLessThan(rate({ ...hills, h: 400 }).stars!);
    // A big valley: ridges 1,300 m above the model floor, usable top 2,950 m above it, so 2,300 m above half way.
    expect(rate({ w: 3, h: 2950, cuPot: 400, ridge: 1300, relief: 400 }).stars).toBe(rate({ w: 3, h: 2300, cuPot: 400, relief: 400 }).stars);
  });
  it('caps wind in the climb, easing it on strong days, and removes convective gust', () => {
    const day = { h: 1900, cuPot: -200, wair: 27, w10: 15, g10: 30 };
    expect([rate({ ...day, w: 2.8 }), rate({ ...day, w: 1.5 })]).toMatchObject([{ stars: 4, factor: 'wind-aloft' }, { stars: 1.9, factor: 'wind-aloft' }]);
  });
  it('keeps ridge-level wind on the launch curve and eases wind clear of mountain ridges with the top above them', () => {
    const day = { w: 3, h: 2200, cuPot: 300, relief: 400 };
    expect([rate({ ...day, near: 28 }), rate({ ...day, wair: 28, ridge: 1700 }), rate({ ...day, wair: 28, ridge: 950 }), rate({ ...day, wair: 28 }), rate({ w: 3, h: 2200, cuPot: 300, wair: 28 })])
      .toMatchObject([{ stars: 1.6, factor: 'wind-aloft' }, { stars: 2.9, factor: 'wind-aloft' }, { stars: 3.55, factor: 'wind-aloft' }, { stars: 4.25 }, { stars: 4.25 }]);
  });
  it('eases wind in proportion to thermal strength', () => {
    expect([1.5, 2.25, 3].map(w => rate({ w, h: 2400, cuPot: 300, wair: 28 }).stars)).toEqual([1.6, 2.9, 4.25]);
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
  it('lowers the gale cautions with relief while reserving hard hazards for severe wind', () => {
    expect([0, 500, 300].map(relief => rate({ w: 2.2, h: 1300, cuPot: -400, wair: 40, relief })))
      .toMatchObject([
        { status: 'valid', stars: 0.95, factor: 'wind-aloft', checks: 0 },
        { status: 'valid', stars: 0.5, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT },
        { status: 'valid', stars: 0.9, checks: 0 }
      ]);
    const day = { w: 3, h: 2200, cuPot: 300 };
    expect([
      rate({ ...day, wair: 44 }),
      rate({ ...day, wair: 46 }),
      rate({ ...day, near: 37, relief: 400 }),
      rate({ ...day, wlow: 37, relief: 400 }),
      rate({ ...day, wair: 50 }),
      rate({ ...day, near: 50, relief: 400 }),
      rate({ ...day, wlow: 50, relief: 400 })
    ]).toMatchObject([
      { status: 'valid', stars: 1, checks: 0 },
      { status: 'valid', stars: 0.5, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT },
      { status: 'valid', stars: 0.5, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT },
      { status: 'valid', stars: 0.5, factor: 'wind-low', checks: STAR_CHECK_WIND_LOW },
      { status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT },
      { status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT },
      { status: 'hazard', stars: 0, factor: 'wind-low', checks: STAR_CHECK_WIND_LOW }
    ]);
  });
  it('cautions paired 38 km/h column wind and makes 45 km/h full-column or 38 km/h 10 m wind a hard hazard', () => {
    const day = { w: 3, h: 2200, cuPot: 300 };
    expect([
      rate({ ...day, wlow: 39, wair: 39 }),
      rate({ ...day, wlow: 45, wair: 45 }),
      rate({ ...day, wlow: 45, wair: 30 }),
      rate({ ...day, wlow: 30, wair: 45 }),
      rate({ ...day, wlow: 45, near: 45, wair: 20 }),
      finishStarRating(rateStarColumn({ ...input(day), wind10mMps: kmh(38), lowWindMps: kmh(38) }, PARAMETERISED), 0, 0)
    ]).toMatchObject([
      { status: 'valid', stars: 0.5, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT },
      { status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_LOW | STAR_CHECK_WIND_ALOFT },
      { status: 'valid', stars: 0.5, factor: 'wind-low', checks: STAR_CHECK_WIND_LOW },
      { status: 'valid', stars: 0.5, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT },
      { status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_LOW | STAR_CHECK_WIND_ALOFT },
      { status: 'hazard', stars: 0, factor: 'wind-low', checks: STAR_CHECK_WIND_LOW }
    ]);
    // Paired 45 km/h column hazard without triggering 50 km/h single-band low hazard when wlow=45 in mountain relief or via column check:
    expect(rate({ ...day, wlow: 45, wair: 45 }).status).toBe('hazard');
    expect(finishStarRating(rateStarColumn({ ...input({ ...day, wlow: 45, wair: 45 }), lowWindMps: kmh(45), clearWindMps: kmh(45) }, PARAMETERISED), 0, 0).status).toBe('hazard');
  });
  it('rates strong wind near the ground', () => {
    expect([rate({ w: 2.4, h: 1500, cuPot: 400, wair: 22, wlow: 40 }), rate({ w: 0, h: 0, cuPot: -400, wlow: 50 })])
      .toMatchObject([{ stars: 0.8, factor: 'wind-low' }, { status: 'hazard', factor: 'wind-low' }]);
  });
  it('holds back very strong thermals, less in flat country', () => {
    expect([400, 0].map(relief => rate({ w: 4.6, h: 3000, cuPot: -400, wair: 15, relief })))
      .toMatchObject([{ stars: 3.5, factor: 'strong-thermals' }, { stars: 4.5, factor: 'strong-thermals' }]);
  });
  it('never rates a column higher for a missing gust', () => {
    const day = { w: 3, h: 2200, cuPot: 300 };
    expect([rate({ ...day, g10: 50 }), rate({ ...day, g10: null })])
      .toMatchObject([{ status: 'hazard', factor: 'gusts' }, { status: 'valid', stars: 3, factor: 'hazard-data-missing' }]);
    expect(rate(day).stars).toBeGreaterThan(3);
  });
  it('tapers gust excess and convective allowance out linearly by 36 km/h raw gust across all supports (#870)', () => {
    for (const gustWindowH of [0, 1, 3]) {
      const model = { ...PARAMETERISED, gustWindowH };
      const capped = (g10: number) => rate({ w: 3, h: 2500, cuPot: 400, wair: 5, g10 }, 0, model);
      const stars = [24, 28, 30, 33, 35.9, 36, 39, 40, 43].map(gust => capped(gust).stars!);
      for (let i = 1; i < stars.length; i++) expect(stars[i]).toBeLessThanOrEqual(stars[i - 1]!);
      // At 35.9 km/h, taper is tiny (> 1★); from 36 km/h raw, every support converges to raw launch gust.
      expect(capped(35.9).stars!).toBeGreaterThan(1);
      expect(capped(36)).toMatchObject({ status: 'valid', stars: 1, factor: 'gusts' });
      expect(capped(39)).toMatchObject({ status: 'valid', stars: 0.6, factor: 'gusts', checks: 0 });
      expect(capped(40)).toMatchObject({ status: 'valid', stars: 0.5, factor: 'gusts', checks: STAR_CHECK_GUSTS });
      expect(capped(44)).toMatchObject({ status: 'valid', stars: 0.5, factor: 'gusts', checks: STAR_CHECK_GUSTS });
      expect(capped(50)).toMatchObject({ status: 'hazard', stars: 0, factor: 'gusts', checks: STAR_CHECK_GUSTS });
      expect(capped(24).stars).toBeGreaterThan(4);
    }
  });
  it('makes a storm bolt the storm by day and at night', () => {
    expect(finishStarRating(rateStarColumn(input({ w: 2.4, h: 1500, cuPot: -700, cape: 3000 }), PARAMETERISED), 0.3, 0, true))
      .toMatchObject({ status: 'hazard', factor: 'storm', flags: STAR_FLAG_STORM });
    expect(finishStarRating(rateStarColumn(input({ w: 2.4, h: 1500, cuPot: -700, cape: 3000, daylight: false }), PARAMETERISED), 0.3, 0, true))
      .toMatchObject({ status: 'hazard', stars: 0, factor: 'storm', flags: STAR_FLAG_STORM });
  });
  it('makes interval-maximum gusts a hazard after the window support', () => {
    const icon = { ...PARAMETERISED, gustWindowH: 1 };
    expect(rate({ w: 3, h: 1500, cuPot: 400, g10: 55 }, 0, icon)).toMatchObject({ status: 'hazard', factor: 'gusts' });
  });
  it('cautions gusts from 40 km/h and makes a source gust from 50 km/h a hazard whatever its window', () => {
    for (const gustWindowH of [0, 1, 3]) {
      const model = { ...PARAMETERISED, gustWindowH };
      expect(rate({ w: 2.4, h: 1500, cuPot: 400, g10: 45 }, 0, model)).toMatchObject({ status: 'valid', stars: 0.5, factor: 'gusts', checks: STAR_CHECK_GUSTS });
      expect(rate({ w: 2.4, h: 1500, cuPot: 400, g10: 50 }, 0, model)).toMatchObject({ status: 'hazard', stars: 0, factor: 'gusts', checks: STAR_CHECK_GUSTS });
    }
  });
  it('caps blue but unstable air', () => {
    expect(rate({ w: 2.6, h: 1700, cuPot: -400, cape: 1300 })).toMatchObject({ factor: 'storms', stars: expect.closeTo(3.4, 5) });
  });
  it('caps a storm ring and makes the dilation a hazard', () => {
    expect([1, 2].map(near => rate({ w: 2.4, h: 1500, cuPot: 400 }, 0, PARAMETERISED, near as 1 | 2)))
      .toMatchObject([{ stars: 1, factor: 'storm-nearby' }, { status: 'hazard', factor: 'storm-nearby' }]);
  });
});

/** One rule at a time: every other input is calm, so a broken rule cannot hide behind another that reacts to the same weather (#1999). */
describe('star rating rules alone', () => {
  const calm = { w: 3.4, h: 2400, cuPot: 400 };
  it('rates the calm day 5 stars', () => {
    expect(rate(calm)).toEqual({ status: 'valid', stars: 5, factor: 'climb', flags: 0, checks: 0 });
  });
  it('scales CAPE by the model before the storm cap', () => {
    const half = { ...PARAMETERISED, capeFactor: 0.5 };
    expect(rate({ ...calm, cape: 800 }, 0, half)).toEqual(rate({ ...calm, cape: 400 }));
    expect(rate({ ...calm, cape: 800 }, 0, half).stars).toBeGreaterThan(rate({ ...calm, cape: 800 }).stars!);
  });
  it('makes light rain a storm under a moist top, and not under a dry one', () => {
    const ready = { ...calm, cape: 1500, odPot: 100 }, light = 0.2;
    expect(rate({ ...ready, rhTop: 90 }, light)).toMatchObject({ status: 'hazard', factor: 'storm' });
    expect(rate({ ...ready, rhTop: 60 }, light)).toMatchObject({ status: 'valid', factor: 'storms' });
    expect(rate({ ...ready, rhTop: 85 }, light)).toMatchObject({ status: 'hazard', factor: 'storm' });
    expect(rate({ ...ready, rhTop: 90 }, 0.05)).toMatchObject({ status: 'valid', factor: 'storms' });
  });
  it('caps cumulus spreading out under a humid top', () => {
    const spreading = rate({ ...calm, odPot: 200, rhTop: 88 });
    expect(spreading).toMatchObject({ status: 'valid', factor: 'spreading-out' });
    expect(spreading.stars).toBeLessThan(5);
    // Either alone is no cap: a dry top over deep cumulus, or a humid top over shallow cumulus.
    expect(rate({ ...calm, odPot: 200 })).toEqual(rate(calm));
    expect(rate({ ...calm, rhTop: 88 })).toEqual(rate(calm));
  });
  it('weights low cloud to weak-thermal hours under cumulus', () => {
    const weak = { w: 1, h: 2400, cuPot: 400 }, capped = rate({ ...weak, low: 90 });
    expect(capped).toMatchObject({ status: 'valid', factor: 'low-cloud' });
    expect(capped.stars).toBeLessThan(rate(weak).stars!);
    // The same low cloud under strong cumulus climbs leaves the rating alone.
    expect(rate({ ...calm, low: 90 })).toEqual(rate(calm));
  });
});

describe('star rating states', () => {
  it('evaluates wind, rain and storm hazards at night while preserving night and 0★ when calm', () => {
    const night: Case = { w: 0, h: 0, cuPot: -400, daylight: false };
    expect(rate(night, 0)).toEqual({ status: 'valid', stars: 0, factor: 'night', flags: 0, checks: 0 });
    expect(rate({ ...night, g10: 54 }, 0))
      .toEqual({ status: 'hazard', stars: 0, factor: 'gusts', flags: 0, checks: STAR_CHECK_GUSTS });
    expect(rate({ ...night, wlow: 50.4 }, 0))
      .toEqual({ status: 'hazard', stars: 0, factor: 'wind-low', flags: 0, checks: STAR_CHECK_WIND_LOW });
    expect(rate(night, 2))
      .toEqual({ status: 'hazard', stars: 0, factor: 'rain', flags: STAR_FLAG_WET, checks: 0 });
    expect(rate({ ...night, g10: 54, wlow: 50.4 }, 2))
      .toEqual({ status: 'hazard', stars: 0, factor: 'rain', flags: STAR_FLAG_WET, checks: STAR_CHECK_WIND_LOW | STAR_CHECK_GUSTS });
    expect(rate({ ...night, wlow: 80, cape: 3000 }, 5))
      .toEqual({ status: 'hazard', stars: 0, factor: 'showers', flags: STAR_FLAG_STORM | STAR_FLAG_WET, checks: STAR_CHECK_WIND_LOW });
    // Storm ring keeps its flag under night; storm dilation is a hazard.
    expect(rate(night, 0, PARAMETERISED, 1))
      .toEqual({ status: 'valid', stars: 0, factor: 'night', flags: STAR_FLAG_STORM, checks: 0 });
    expect(rate(night, 0, PARAMETERISED, 2))
      .toEqual({ status: 'hazard', stars: 0, factor: 'storm-nearby', flags: STAR_FLAG_STORM, checks: 0 });
  });
  it('is unavailable without core inputs', () => {
    const column = rateStarColumn({ ...input({ w: 2, h: 1000, cuPot: 0 }), thermalVelocityMps: null }, PARAMETERISED);
    expect(finishStarRating(column, 0, 0)).toMatchObject({ status: 'unavailable', stars: null });
  });
  it('keeps known daylight hazards without thermal or wind inputs', () => {
    const noLift = (c: Case, extra: Partial<StarRatingInput> = {}) =>
      rateStarColumn({ ...input(c), thermalVelocityMps: null, thermalTopM: null, ...extra }, PARAMETERISED);
    const day = { w: 2, h: 1000, cuPot: 0 };
    expect(finishStarRating(noLift(day), 5, 0)).toMatchObject({ status: 'hazard', stars: 0, factor: 'rain' });
    expect(finishStarRating(noLift({ ...day, cape: 800 }), 0.6, 0)).toMatchObject({ status: 'hazard', factor: 'showers' });
    expect(finishStarRating(noLift({ ...day, g10: 50 }), 0, 0)).toMatchObject({ status: 'hazard', factor: 'gusts' });
    expect(finishStarRating(noLift(day, { blMeanWindMps: null, wind10mMps: null, lowWindMps: kmh(50) }), 0, 0))
      .toMatchObject({ status: 'hazard', factor: 'wind-low' });
    expect(finishStarRating(noLift(day), 0, 2)).toMatchObject({ status: 'hazard', factor: 'storm-nearby' });
    expect(finishStarRating(noLift(day), 0.2, 1)).toEqual({ status: 'unavailable', stars: null, factor: null, flags: 0, checks: 0 });
  });
  it('after sunset inside a daylight interval keeps hazards and is otherwise night', () => {
    const dusk = (c: Case, rain: number | null = 0, bolt = false) => finishStarRating(rateStarColumn(input(c), PARAMETERISED, false), rain, 0, bolt);
    expect(dusk({ w: 3.4, h: 2400, cuPot: 400 })).toEqual({ status: 'valid', stars: 0, factor: 'night', flags: 0, checks: 0 });
    expect(dusk({ w: 3.4, h: 2400, cuPot: 400, wair: 80 })).toMatchObject({ status: 'hazard', factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT });
    expect(dusk({ w: 3.4, h: 2400, cuPot: 400 }, 0, true)).toMatchObject({ status: 'hazard', factor: 'storm' });
    expect(dusk({ w: 0, h: 0, cuPot: -400 }, 5)).toMatchObject({ status: 'hazard', factor: 'rain' });
    // The storm ring keeps its flag; an unrated column stays unavailable.
    expect(finishStarRating(rateStarColumn(input({ w: 3.4, h: 2400, cuPot: 400 }), PARAMETERISED, false), 0, 1))
      .toEqual({ status: 'valid', stars: 0, factor: 'night', flags: STAR_FLAG_STORM, checks: 0 });
    expect(finishStarRating(rateStarColumn({ ...input({ w: 3, h: 2000, cuPot: 400 }), thermalVelocityMps: null }, PARAMETERISED, false), 0, 0).status).toBe('unavailable');
  });
  it('keeps known hazards at night without core thermal inputs and is otherwise unavailable', () => {
    const column = rateStarColumn({ ...input({ w: 0, h: 0, cuPot: -400, g10: 54, cape: 3000, daylight: false }), thermalVelocityMps: null }, PARAMETERISED);
    expect([rainHazard(column, 5), finishStarRating(column, 5, 2)]).toEqual([
      'showers',
      { status: 'hazard', stars: 0, factor: 'showers', flags: STAR_FLAG_STORM | STAR_FLAG_WET, checks: STAR_CHECK_GUSTS }
    ]);
    const calm = rateStarColumn({ ...input({ w: 0, h: 0, cuPot: -400, daylight: false }), thermalVelocityMps: null }, PARAMETERISED);
    expect(finishStarRating(calm, 0, 1)).toEqual({ status: 'unavailable', stars: null, factor: null, flags: 0, checks: 0 });
  });
  it('caps at 3 stars without rain, CAPE or gust and sets STAR_CHECK_HAZARD_INPUT_MISSING (#577)', () => {
    expect([rate({ w: 3.4, h: 2400, cuPot: 400 }, null), rate({ w: 3.4, h: 2400, cuPot: 400, cape: null }), rate({ w: 3.4, h: 2400, cuPot: 400, g10: null })])
      .toMatchObject(Array(3).fill({ stars: 3, factor: 'hazard-data-missing', checks: STAR_CHECK_HAZARD_INPUT_MISSING }));
    // Even below 3★ (where climb/height wins factor) or at night, missing CAPE/gust/rain still sets STAR_CHECK_HAZARD_INPUT_MISSING.
    expect(rate({ w: 1.5, h: 700, cuPot: -200, cape: null }, 0)).toMatchObject({ status: 'valid', checks: STAR_CHECK_HAZARD_INPUT_MISSING });
    expect(rate({ w: 0, h: 0, cuPot: -400, daylight: false, g10: null }, 0)).toMatchObject({ status: 'valid', factor: 'night', checks: STAR_CHECK_HAZARD_INPUT_MISSING });
    expect(rate({ w: 0, h: 0, cuPot: -400, daylight: false }, null)).toMatchObject({ status: 'valid', factor: 'night', checks: STAR_CHECK_HAZARD_INPUT_MISSING });
    expect(rainHazard(rateStarColumn(input({ w: 3, h: 2000, cuPot: 400 }), PARAMETERISED), null)).toBeNull();
  });
  it('caps an unknown wind band at 3 stars with its check bit, and reads an empty band as calm', () => {
    const missing = finishStarRating(rateStarColumn({ ...input({ w: 3.4, h: 2400, cuPot: 400, wair: 10, g10: 15 }), clearWindMps: null }, PARAMETERISED), 0, 0);
    expect(missing).toMatchObject({ stars: 3, factor: 'hazard-data-missing', checks: STAR_CHECK_WIND_PROFILE_MISSING });
    expect(rate({ w: 3.4, h: 2400, cuPot: 400, wair: 10, g10: 15, near: 0 })).toMatchObject({ stars: 5, checks: 0 });
  });
  it('incomplete wind band preserves proven in-column gale hazard', () => {
    const base = input({ w: 3.4, h: 2400, cuPot: 400, wair: 10, g10: 15 });
    // Proven 16 m/s (57.6 km/h) gale inside an incomplete band stays a wind-aloft hazard even with a sub-3★ low-cloud cap.
    const gale = finishStarRating(rateStarColumn({
      ...base, clearWindMps: 16, lowCloudPercent: 100, saturatedLayerM: GROUND + 75, windProfileMissing: true
    }, PARAMETERISED), 0, 0);
    expect(gale).toMatchObject({ status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT | STAR_CHECK_WIND_PROFILE_MISSING | STAR_CHECK_LOW_CLOUD });
    // Observed moderate wind below the gale threshold still applies its wind cap alongside the missing-profile check.
    const breezy = finishStarRating(rateStarColumn({
      ...input({ w: 1.5, h: 2400, cuPot: 400, g10: 15 }), clearWindMps: 9, windProfileMissing: true
    }, PARAMETERISED), 0, 0);
    expect(breezy.status).toBe('valid');
    expect(breezy.stars).toBeLessThan(3);
    expect(breezy).toMatchObject({ factor: 'wind-aloft', checks: STAR_CHECK_WIND_PROFILE_MISSING });
    // Control: incomplete band with light 4 m/s winds stays valid, <= 3★, and emits wind-profile-missing.
    const control = finishStarRating(rateStarColumn({
      ...base, lowWindMps: 4, nearWindMps: 4, clearWindMps: 4, windProfileMissing: true
    }, PARAMETERISED), 0, 0);
    expect(control).toMatchObject({ status: 'valid', stars: 3, factor: 'hazard-data-missing', checks: STAR_CHECK_WIND_PROFILE_MISSING });
    // True 0 m/s calm with complete bands stays complete.
    const calm = finishStarRating(rateStarColumn({
      ...base, lowWindMps: 0, nearWindMps: 0, clearWindMps: 0, windProfileMissing: false
    }, PARAMETERISED), 0, 0);
    expect(calm).toMatchObject({ status: 'valid', stars: 5, checks: 0 });
  });
  it('softens 50–59 km/h wind aloft to a warning when high in a deep climb or decoupled above a capping inversion (#1022)', () => {
    const evalWith = (c: Case, extra: Partial<StarRatingInput> = {}) =>
      finishStarRating(rateStarColumn({ ...input(c), ...extra }, PARAMETERISED), 0, 0);
    // 2,000 m TOL in flatland with 54 km/h clear-band wind starting at 1,800 m AGL: softened to a ½★ warning.
    const highFlat = evalWith({ w: 2.6, h: 2000, cuPot: 300, wair: 54 }, { clearWindReachM: () => GROUND + 1800 });
    expect(highFlat).toMatchObject({ status: 'valid', stars: 0.5, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT });
    // Same 54 km/h wind starting below 1,000 m AGL (700 m AGL), or non-finite reach (Infinity): stays a hard hazard.
    expect(evalWith({ w: 2.6, h: 2000, cuPot: 300, wair: 54 }, { clearWindReachM: () => GROUND + 700 }))
      .toMatchObject({ status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT });
    expect(evalWith({ w: 2.6, h: 2000, cuPot: 300, wair: 54 }, { clearWindReachM: () => Infinity }))
      .toMatchObject({ status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT });
    // Mountain deep climb: 54 km/h clear-band wind starting >= 1000 m above both ground and ridge softens; < ridge+1000 m stays hard.
    const mtnBase: Case = { w: 2.6, h: 2200, cuPot: 300, relief: 600, ridge: 700, wair: 54 };
    expect(evalWith(mtnBase, { clearWindReachM: () => GROUND + 1750 }))
      .toMatchObject({ status: 'valid', stars: 0.5, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT });
    expect(evalWith(mtnBase, { clearWindReachM: () => GROUND + 1300 }))
      .toMatchObject({ status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT });
    // Extreme upper wind (>= 60 km/h) always stays a hard hazard, even at 1,800 m AGL.
    expect(evalWith({ w: 2.6, h: 2000, cuPot: 300, wair: 60 }, { clearWindReachM: () => GROUND + 1800 }))
      .toMatchObject({ status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT });
    // Incomplete wind profile never softens wind aloft (even at 48 km/h).
    expect(evalWith({ w: 2.6, h: 2000, cuPot: 300, wair: 48 }, { clearWindReachM: () => GROUND + 1800, windProfileMissing: true }))
      .toMatchObject({ status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT | STAR_CHECK_WIND_PROFILE_MISSING });
    // Full-column gale (wlow >= 45 && aloft >= 45) never softens when unshielded.
    expect(evalWith({ w: 2.6, h: 2000, cuPot: 300, wlow: 46, wair: 54 }, { clearWindReachM: () => GROUND + 1800 }))
      .toMatchObject({ status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_LOW | STAR_CHECK_WIND_ALOFT });
    // Sledder below a capping inversion (calm through inversion lid, 54 km/h ridge/low wind above): softened to unhatched 0★ + warning.
    const sledder: Case = { w: 0, h: 0, cuPot: -400, relief: 600, ridge: 700, near: 54 };
    expect(evalWith(sledder, { subInversionWindMps: kmh(22) }))
      .toMatchObject({ status: 'valid', stars: 0, factor: 'no-thermals', checks: STAR_CHECK_WIND_ALOFT });
    expect(evalWith({ ...sledder, near: 20, wlow: 54 }, { subInversionWindMps: kmh(22) }))
      .toMatchObject({ status: 'valid', stars: 0, factor: 'no-thermals', checks: STAR_CHECK_WIND_LOW });
    // Wind picking up inside the inversion (>= ridgeGale 36 km/h): stays a hard hazard at 54 km/h.
    expect(evalWith(sledder, { subInversionWindMps: kmh(36) }))
      .toMatchObject({ status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT });
    // No confirmed inversion (null), extreme ridge wind (>= 60 km/h), or incomplete profile: stays a hard hazard.
    expect(evalWith(sledder, { subInversionWindMps: null }))
      .toMatchObject({ status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT });
    expect(evalWith({ ...sledder, near: 60 }, { subInversionWindMps: kmh(20) }))
      .toMatchObject({ status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT });
    expect(evalWith(sledder, { subInversionWindMps: kmh(20), windProfileMissing: true }))
      .toMatchObject({ status: 'hazard', stars: 0, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT | STAR_CHECK_WIND_PROFILE_MISSING });
  });
  it('names quality, never a cap at 5, on a 5 star hour', () => {
    expect(rate({ w: 3.4, h: 2400, cuPot: 400, wair: 10, g10: 15 })).toMatchObject({ stars: 5, factor: 'climb' });
  });
  it('shows half a star for any rated daytime thermal hour', () => {
    expect(rate({ w: 1, h: 300, cuPot: -400 }).stars).toBe(0.5);
  });
  it('separates no thermals from cloud too low', () => {
    expect([rate({ w: 0, h: 0, cuPot: -400 }), rate({ w: 2, h: 0, cuPot: 400 })])
      .toMatchObject([{ status: 'valid', stars: 0, factor: 'no-thermals' }, { stars: 0, factor: 'cloud-too-low' }]);
  });
  it('packs reasons with flags', () => {
    const r = rate({ w: 2.4, h: 1500, cuPot: 400 }, 0, PARAMETERISED, 1);
    expect(decodeStarReason(starReasonCode(r)!)).toEqual({ factor: 'storm-nearby', flags: STAR_FLAG_STORM, checks: 0 });
  });
  it('marks every wind hazard as a check bit and keeps the factor order', () => {
    const column = rateStarColumn(input({ w: 2.4, h: 1500, cuPot: 400, wlow: 60, g10: 60 }), PARAMETERISED);
    const r = finishStarRating(column, 0, 0);
    expect(r).toMatchObject({ status: 'hazard', factor: 'wind-low' });
    expect(r.checks & (STAR_CHECK_WIND_LOW | STAR_CHECK_GUSTS)).toBe(STAR_CHECK_WIND_LOW | STAR_CHECK_GUSTS);
    const code = starReasonCode(r)!;
    expect(decodeStarReason(code)).toEqual({ factor: 'wind-low', flags: r.flags, checks: r.checks });
    expect(decodeStarReason(code & 255).checks).toBe(0);
    expect(decodeStarReason(4080)).toEqual({ factor: 'wind-low', flags: 7, checks: 15 });
    expect(decodeStarReason(8176)).toEqual({ factor: 'wind-low', flags: 7, checks: 31 });
  });
  it('keeps starReasonCode within Int16 across every factor, flag and check combination', () => {
    const factors = [
      'night', 'no-thermals', 'cloud-too-low', 'climb', 'height', 'strong-thermals', 'wind-aloft', 'gusts',
      'storms', 'spreading-out', 'rain', 'low-cloud', 'hazard-data-missing', 'storm-nearby', 'storm', 'showers', 'wind-low'
    ] as const;
    let maxCode = 0;
    for (const factor of factors) {
      for (let flags = 0; flags <= 7; flags++) {
        for (let checks = 0; checks <= (STAR_CHECK_WIND_LOW | STAR_CHECK_GUSTS | STAR_CHECK_WIND_ALOFT | STAR_CHECK_WIND_PROFILE_MISSING | STAR_CHECK_LOW_CLOUD | STAR_CHECK_BOUNDARY_INCOMPLETE | STAR_CHECK_HAZARD_INPUT_MISSING); checks++) {
          const code = starReasonCode({ status: 'valid', stars: 1, factor, flags, checks })!;
          expect(code).toBeLessThanOrEqual(32767);
          expect(decodeStarReason(code)).toEqual({ factor, flags, checks });
          if (code > maxCode) maxCode = code;
        }
      }
    }
    expect(maxCode).toBe(32752);
  });
  it('stores exact steps that never round above a cap', () => {
    expect([storedStars(3.49), shownStars(storedStars(3.49)), storedStars(1.9)]).toEqual([3.45, 3, 1.9]);
  });
});

describe('star rating monotonicity', () => {
  const base: Case = { w: 2.4, h: 1500, cuPot: 200, odPot: -100, rhTop: 82, wair: 18, g10: 26, cape: 500, low: 50 };
  const value = (c: Case, rain = 0.15) => { const r = rate(c, rain); return r.status === 'hazard' ? 0 : r.stars!; };
  const worse: [keyof Case, number[]][] = [['wair', [10, 20, 30, 40, 50]], ['g10', [20, 30, 40, 50]], ['cape', [0, 400, 800, 1600, 3000]],
    ['rhTop', [60, 85, 95]], ['odPot', [-400, -100, 100, 400]], ['wlow', [0, 20, 35, 50]], ['near', [0, 20, 30, 40]], ['relief', [0, 250, 500]], ['low', [0, 70, 100]]];
  for (const [key, steps] of worse) it(`never rises with ${key}`, () => {
    const values = steps.map(x => value({ ...base, [key]: x }));
    expect(values).toEqual([...values].sort((a, b) => b - a));
  });
  it('never rises with rain', () => {
    const values = [0, 0.1, 0.3, 0.6, 1, 2].map(rain => value(base, rain));
    expect(values).toEqual([...values].sort((a, b) => b - a));
  });
  it('never falls with climb below the strong-thermal limit or with height', () => {
    const climb = [1, 1.5, 2, 2.5, 3, 3.5].map(w => value({ ...base, w, wair: 10, g10: 15 }));
    const height = [300, 800, 1500, 2500].map(h => value({ ...base, h, wair: 10, g10: 15 }));
    expect([climb, height]).toEqual([climb, height].map(values => [...values].sort((a, b) => a - b)));
  });
});

describe('low cloud on high terrain (STAR-09 / MET-01)', () => {
  // A blue, weak-thermal hour under full low cloud: the low-cloud cap leads wherever that cover counts.
  const column = (pressure: number): StarRatingInput => ({ ...input({ w: 1.2, h: 1500, cuPot: -300, low: 100 }), surfacePressureHpa: pressure });
  const stars = (pressure: number, model: StarModel) => finishStarRating(rateStarColumn(column(pressure), model), 0, 0);
  const TERRAIN_FOLLOWING: StarModel = { ...PARAMETERISED, lowCloudTopHpa: null };

  it('keeps NCEP fixed-pressure low cloud active across 820 -> 819 hPa and ramps it out smoothly to 642 hPa', () => {
    expect(stars(820, PARAMETERISED)).toMatchObject({ factor: 'low-cloud', stars: 1 });
    expect(stars(819, PARAMETERISED)).toMatchObject({ factor: 'low-cloud', stars: 1 });
    // Smooth ramp from 692 hPa down to 642 hPa, then dropped below 642 hPa without a cliff.
    const sweep = [700, 692, 680, 667, 650, 643, 642, 641, 620].map(p => stars(p, PARAMETERISED).stars!);
    for (let i = 1; i < sweep.length; i++) expect(sweep[i]!).toBeGreaterThanOrEqual(sweep[i - 1]!);
    expect(stars(692, PARAMETERISED)).toMatchObject({ factor: 'low-cloud', stars: 1 });
    expect(stars(642, PARAMETERISED).factor).not.toBe('low-cloud');
    expect(stars(641, PARAMETERISED).stars).toBe(stars(642, PARAMETERISED).stars);
  });

  it('preserves terrain-following low cloud on high ground for ICON/WRF', () => {
    for (const p of [820, 819, 642, 600]) {
      expect(stars(p, TERRAIN_FOLLOWING)).toMatchObject({ factor: 'low-cloud', stars: 1 });
    }
  });
});


describe('strong thermals beneath a low deck', () => {
  const clear = input({ w: 3.4, h: 2400, cuPot: 400, wair: 10, g10: 15 });
  const deck = { ...clear, lowCloudPercent: 100, saturatedLayerM: GROUND + 75 };
  const stars = (column: StarRatingInput, model = PARAMETERISED) => finishStarRating(rateStarColumn(column, model), 0, 0);
  const TERRAIN_FOLLOWING: StarModel = { ...PARAMETERISED, lowCloudTopHpa: null };

  it('caps corroborated low cloud without lowering the LCL-only ceiling', () => {
    expect(stars(clear)).toMatchObject({ stars: 5 });
    expect(stars(deck)).toMatchObject({ status: 'valid', stars: 1, factor: 'low-cloud' });
    expect(starLiftTopM(deck)).toBe(starLiftTopM(clear));
  });

  it('keeps a single moist level with confirmed clear low cloud or cloud amount alone from establishing a deck', () => {
    for (const column of [{ ...deck, saturatedLayerM: null },
      { ...deck, lowCloudPercent: 10 }, { ...deck, saturatedLayerM: GROUND + 1200 },
      { ...clear, lowCloudPercent: null, saturatedLayerM: null }]) expect(stars(column).stars).toBe(5);
  });

  it('withholds 5★ when saturated-layer deck evidence conflicts with unconfirmed low-band coverage', () => {
    expect(stars({ ...deck, lowCloudPercent: null })).toMatchObject({ status: 'valid', stars: 3, factor: 'low-cloud' });
    expect(stars({ ...deck, lowCloudPercent: null }, TERRAIN_FOLLOWING)).toMatchObject({ status: 'valid', stars: 3, factor: 'low-cloud' });
    expect(stars({ ...deck, surfacePressureHpa: 642 })).toMatchObject({ status: 'valid', stars: 3, factor: 'low-cloud' });
    expect(stars({ ...deck, surfacePressureHpa: 641 })).toMatchObject({ status: 'valid', stars: 3, factor: 'low-cloud' });
    expect(stars({ ...deck, surfacePressureHpa: 640, lowCloudPercent: 0 })).toMatchObject({ status: 'valid', stars: 3, factor: 'low-cloud' });
    expect(stars({ ...clear, surfacePressureHpa: 640, lowCloudPercent: 100 })).toMatchObject({ status: 'valid', stars: 5 });
  });

  it('sweeps 820 -> 819 hPa and around 642 hPa smoothly on 1,800 m high terrain without a 1★ -> 5★ cliff', () => {
    const highTerrainDeck: StarRatingInput = { ...deck, terrainM: 1800, ridgeM: 1800, thermalTopM: 4200,
      effectiveCloudLimitM: 4200, surfaceLclM: 3800, mixedLayerLclM: 4500, saturatedLayerM: 1875 };
    // No cliff across 820 -> 819 hPa for either fixed-pressure (GFS/RRFS) or terrain-following (ICON/WRF).
    for (const model of [PARAMETERISED, TERRAIN_FOLLOWING]) {
      expect(stars({ ...highTerrainDeck, surfacePressureHpa: 820 }, model)).toMatchObject({ stars: 1, factor: 'low-cloud' });
      expect(stars({ ...highTerrainDeck, surfacePressureHpa: 819 }, model)).toMatchObject({ stars: 1, factor: 'low-cloud' });
    }
    // Smooth 1 hPa sweep across 700 -> 630 hPa for GFS/RRFS: monotonic, <= 0.05★ per hPa, never jumps to 5★.
    let prev = stars({ ...highTerrainDeck, surfacePressureHpa: 700 }, PARAMETERISED).stars!;
    expect(prev).toBe(1);
    for (let p = 699; p >= 630; p--) {
      const cur = stars({ ...highTerrainDeck, surfacePressureHpa: p }, PARAMETERISED);
      expect(cur.factor).toBe('low-cloud');
      expect(cur.stars!).toBeGreaterThanOrEqual(prev);
      expect(cur.stars! - prev).toBeLessThanOrEqual(0.051);
      expect(cur.stars!).toBeLessThanOrEqual(3);
      prev = cur.stars!;
    }
    expect(prev).toBe(3);
    // Terrain-following models keep 1★ across the entire sweep.
    expect(stars({ ...highTerrainDeck, surfacePressureHpa: 642 }, TERRAIN_FOLLOWING)).toMatchObject({ stars: 1, factor: 'low-cloud' });
    expect(stars({ ...highTerrainDeck, surfacePressureHpa: 630 }, TERRAIN_FOLLOWING)).toMatchObject({ stars: 1, factor: 'low-cloud' });
  });

  it('uses the weaker evidence continuously and decouples STAR_CHECK_LOW_CLOUD from capF < 3 (#576)', () => {
    expect(stars({ ...deck, lowCloudPercent: 80 })).toMatchObject({ stars: 2, factor: 'low-cloud', checks: STAR_CHECK_LOW_CLOUD });
    // 650 m saturated layer with 100% low cover sets STAR_CHECK_LOW_CLOUD even at capF === 3★.
    expect(stars({ ...deck, saturatedLayerM: GROUND + 650 })).toMatchObject({ stars: 3, factor: 'low-cloud', checks: STAR_CHECK_LOW_CLOUD });
    // 680 m saturated layer with 100% low cover also sets STAR_CHECK_LOW_CLOUD.
    expect(stars({ ...deck, saturatedLayerM: GROUND + 680, lowCloudPercent: 100 }).checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    // Elevated deck (>= 1500 m AGL) does not set STAR_CHECK_LOW_CLOUD.
    expect(stars({ ...deck, saturatedLayerM: GROUND + 1500, lowCloudPercent: 100 }).checks & STAR_CHECK_LOW_CLOUD).toBe(0);
    // HRDPS / unconfirmed low-cover fallback: total cover >= 85% + multi-level saturatedDeckM sets STAR_CHECK_LOW_CLOUD; isolated single wet level (saturatedDeckM: null) does not.
    expect(stars({ ...deck, lowCloudPercent: null, cloudCoverTotalPercent: 90, saturatedLayerM: GROUND + 600, saturatedDeckM: GROUND + 600 }, TERRAIN_FOLLOWING).checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    expect(stars({ ...deck, lowCloudPercent: null, cloudCoverTotalPercent: 90, saturatedLayerM: GROUND + 600, saturatedDeckM: null }, TERRAIN_FOLLOWING).checks & STAR_CHECK_LOW_CLOUD).toBe(0);
    expect(stars({ ...deck, lowCloudPercent: null, cloudCoverTotalPercent: 80, saturatedLayerM: GROUND + 600, saturatedDeckM: GROUND + 600 }, TERRAIN_FOLLOWING).checks & STAR_CHECK_LOW_CLOUD).toBe(0);
  });

  it('retains STAR_CHECK_LOW_CLOUD when lower or tying caps or hazards beat a corroborated low-cloud deck (#689)', () => {
    // 95% low cloud + saturated layer at 475 m AGL => capF = 2★ (< 3★).
    const stratus = { ...input({ w: 2.6, h: 2000, cuPot: 400, wair: 10, g10: 15, low: 95 }), saturatedLayerM: GROUND + 475 };
    expect(stars(stratus)).toMatchObject({ status: 'valid', stars: 2, factor: 'low-cloud', checks: STAR_CHECK_LOW_CLOUD });
    // Weak climb (1½★, factor 'climb') beats capF = 2★ while keeping STAR_CHECK_LOW_CLOUD.
    const weakClimb = stars({ ...stratus, thermalVelocityMps: 1.1, effectiveCloudLimitM: GROUND + 1500, surfaceLclM: GROUND + 3000 - 400 });
    expect(weakClimb.factor).toBe('climb');
    expect(shownStars(weakClimb.stars!)).toBe(1.5);
    expect(weakClimb.checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    // Low dry depth (550–650 m AGL, factor 'height') beats capF = 2★ while keeping STAR_CHECK_LOW_CLOUD.
    const lowHeight = stars({ ...stratus, thermalVelocityMps: 1.8, effectiveCloudLimitM: GROUND + 650 });
    expect(lowHeight.factor).toBe('height');
    expect(shownStars(lowHeight.stars!)).toBe(1.5);
    expect(lowHeight.checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    // Rain (0.6 mm/h, factor 'rain') beats capF = 2★ while keeping STAR_CHECK_LOW_CLOUD.
    const rainy = finishStarRating(rateStarColumn(stratus, PARAMETERISED), 0.6, 0);
    expect(rainy.factor).toBe('rain');
    expect(rainy.checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    // Gusts (38 km/h, factor 'gusts') beat capF = 2★ while keeping STAR_CHECK_LOW_CLOUD.
    const gusty = stars({ ...stratus, gust10mMps: kmh(38) });
    expect(gusty.factor).toBe('gusts');
    expect(gusty.checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    // Storm risk (CAPE 900 J/kg, factor 'storms') beats capF = 2★ while keeping STAR_CHECK_LOW_CLOUD.
    const stormy = stars({ ...stratus, capeJkg: 900 });
    expect(stormy.factor).toBe('storms');
    expect(stormy.checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    // Unconfirmed low-band coverage (capF === 3★) does not set STAR_CHECK_LOW_CLOUD.
    expect(stars({ ...deck, lowCloudPercent: null }).checks & STAR_CHECK_LOW_CLOUD).toBe(0);
    expect(stars({ ...deck, surfacePressureHpa: 642 }).checks & STAR_CHECK_LOW_CLOUD).toBe(0);
  });

  it('keeps STAR_CHECK_LOW_CLOUD off cumulus bases while preserving sub-Cu, shallow, mountain and overcast decks (#936)', () => {
    const cuBase: StarRatingInput = {
      ...input({ w: 2.4, h: 1200, cuPot: 600, wair: 10, g10: 15, low: 90 }),
      thermalTopM: GROUND + 1800, effectiveCloudLimitM: GROUND + 1200, surfaceLclM: GROUND + 1200
    };
    // Broken Cu day: saturation within 150 m below surfaceLclM clears STAR_CHECK_LOW_CLOUD for both confirmed and fallback paths.
    expect(stars({ ...cuBase, saturatedLayerM: GROUND + 1150 }).checks & STAR_CHECK_LOW_CLOUD).toBe(0);
    expect(stars({ ...cuBase, saturatedLayerM: GROUND + 1050 }).checks & STAR_CHECK_LOW_CLOUD).toBe(0);
    expect(stars({ ...cuBase, lowCloudPercent: null, cloudCoverTotalPercent: 90, saturatedLayerM: GROUND + 1150, saturatedDeckM: GROUND + 1150 }, TERRAIN_FOLLOWING).checks & STAR_CHECK_LOW_CLOUD).toBe(0);
    expect(stars({ ...cuBase, lowCloudPercent: null, cloudCoverTotalPercent: 90, saturatedLayerM: GROUND + 1050, saturatedDeckM: GROUND + 1050 }, TERRAIN_FOLLOWING).checks & STAR_CHECK_LOW_CLOUD).toBe(0);
    // Sub-Cu stratus deck (> 150 m below surfaceLclM) still sets STAR_CHECK_LOW_CLOUD for both paths.
    expect(stars({ ...cuBase, saturatedLayerM: GROUND + 1049 }).checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    expect(stars({ ...cuBase, lowCloudPercent: null, cloudCoverTotalPercent: 90, saturatedLayerM: GROUND + 1049, saturatedDeckM: GROUND + 1049 }, TERRAIN_FOLLOWING).checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    // Shallow lifting morning stratus (surfaceLclM - heightRefM = 300 < 500) still sets STAR_CHECK_LOW_CLOUD.
    const shallowStratus: StarRatingInput = {
      ...input({ w: 2.0, h: 300, cuPot: 150, wair: 10, g10: 15, low: 95 }),
      thermalTopM: GROUND + 450, effectiveCloudLimitM: GROUND + 300, surfaceLclM: GROUND + 300, saturatedLayerM: GROUND + 250
    };
    expect(stars(shallowStratus).checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    // Mountain cloud-on-launch stratus (reliefM = 600, ridgeM = zM + 800 => heightRefM = zM + 400, surfaceLclM - heightRefM = 200 < 500).
    const mountainStratus: StarRatingInput = {
      ...input({ w: 2.4, h: 600, cuPot: 150, relief: 600, ridge: 800, wair: 10, g10: 15, low: 95 }),
      thermalTopM: GROUND + 750, effectiveCloudLimitM: GROUND + 600, surfaceLclM: GROUND + 600, saturatedLayerM: GROUND + 550
    };
    expect(stars(mountainStratus).checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    // Big-mountain ridge-engulfing deck (reliefM = 1200, ridgeM = zM + 1200 => heightRefM = zM + 600, surfaceLclM - heightRefM = 500, but surfaceLclM - 150 < ridgeM).
    const bigMountainStratus: StarRatingInput = {
      ...input({ w: 2.4, h: 1100, cuPot: 200, relief: 1200, ridge: 1200, wair: 10, g10: 15, low: 90 }),
      thermalTopM: GROUND + 1300, effectiveCloudLimitM: GROUND + 1100, surfaceLclM: GROUND + 1100, saturatedLayerM: GROUND + 1000
    };
    expect(stars(bigMountainStratus).checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    // Blue day (cuPot = -50 < 0): saturation within 150 m below surfaceLclM still sets STAR_CHECK_LOW_CLOUD.
    const blueDayDeck: StarRatingInput = {
      ...input({ w: 3.0, h: 1300, cuPot: -50, wair: 10, g10: 15, low: 90 }),
      thermalTopM: GROUND + 1250, effectiveCloudLimitM: GROUND + 1300, surfaceLclM: GROUND + 1300, saturatedLayerM: GROUND + 1175
    };
    expect(starLiftTopM(blueDayDeck)!).toBeGreaterThan(GROUND + 1175);
    expect(stars(blueDayDeck).checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    // Non-soarable overcast morning (w = 0.5 => top === null, cuPot = +100) still sets STAR_CHECK_LOW_CLOUD.
    const overcastMorning: StarRatingInput = {
      ...input({ w: 0.5, h: 600, cuPot: 100, wair: 10, g10: 15, low: 95 }),
      thermalTopM: GROUND + 700, effectiveCloudLimitM: GROUND + 600, surfaceLclM: GROUND + 600, saturatedLayerM: GROUND + 550
    };
    expect(starLiftTopM(overcastMorning)).toBeNull();
    expect(stars(overcastMorning).checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    // Non-finite surfaceLclM falls back safely without NaN propagation.
    const nanLcl = stars({ ...cuBase, surfaceLclM: Number.NaN, saturatedLayerM: GROUND + 600 });
    expect(nanLcl.checks & STAR_CHECK_LOW_CLOUD).toBe(STAR_CHECK_LOW_CLOUD);
    expect(Number.isFinite(nanLcl.stars)).toBe(true);
  });
});

describe('storm bolts', () => {
  it('needs the rain floor and the grid class CAPE', () => {
    const parameterised = { convectionResolving: false }, resolving = { convectionResolving: true };
    expect([stormBolt(0.3, 400, parameterised), stormBolt(0.29, 4000, parameterised), stormBolt(0.3, 399, parameterised)]).toEqual([true, false, false]);
    expect([stormBolt(5, 599, resolving), stormBolt(5, 600, resolving)]).toEqual([false, true]);
  });
});

describe('star reason code Int16 budget and gust window excess', () => {
  it('keeps the maximum starReasonCode within signed Int16 (<= 32767) and round-trips through decodeStarReason (#944 SC-07)', () => {
    const allFlags = STAR_FLAG_STORM | STAR_FLAG_UNSTABLE | STAR_FLAG_WET;
    const allChecks = STAR_CHECK_WIND_LOW | STAR_CHECK_GUSTS | STAR_CHECK_WIND_ALOFT | STAR_CHECK_WIND_PROFILE_MISSING
      | STAR_CHECK_LOW_CLOUD | STAR_CHECK_BOUNDARY_INCOMPLETE | STAR_CHECK_HAZARD_INPUT_MISSING;
    const maxCode = starReasonCode({ status: 'hazard', stars: 0, factor: 'wind-low', flags: allFlags, checks: allChecks })!;
    expect(maxCode).toBe(32752);
    expect(maxCode).toBeLessThanOrEqual(32767);
    const packed = Int16Array.of(maxCode)[0]!;
    expect(packed).toBe(maxCode);
    expect(decodeStarReason(packed)).toEqual({ factor: 'wind-low', flags: allFlags, checks: allChecks });
  });

  it('exports gustWindowExcessKmh for interval-maximum vs instant gust normalisation (#944 SC-08)', () => {
    expect(gustWindowExcessKmh(0)).toBe(0);
    expect(gustWindowExcessKmh(1)).toBe(3);
    expect(gustWindowExcessKmh(3)).toBe(6);
  });
});

describe('lazy subInversionWindMps callback', () => {
  const sledder: Case = { w: 0, h: 0, cuPot: -400, relief: 600, ridge: 700 };

  it('skips the callback below severe thresholds, on surface gales, above extreme wind, in strict mode, or when wind is missing', () => {
    const cases: Array<[Case, Partial<StarRatingInput>, Parameters<typeof rateStarColumnWithLimits>[3]]> = [
      // Moderate wind below severe thresholds
      [{ ...sledder, wlow: 30, near: 42 }, {}, undefined],
      // Extreme low & ridge wind (>= 60 km/h) without column gale
      [{ ...sledder, wlow: 60, near: 20 }, {}, undefined],
      [{ ...sledder, wlow: 20, near: 60 }, {}, undefined],
      // Surface gale (>= 45 km/h 10 m wind) with low wind below column gale
      [{ ...sledder, w10: 46, wlow: 54, near: 20 }, {}, undefined],
      // Incomplete wind profile
      [{ ...sledder, near: 54 }, { windProfileMissing: true }, undefined],
      // Strict limits mode
      [{ ...sledder, near: 54 }, {}, { strict: true }],
      // Custom limits raising thresholds above the wind
      [{ ...sledder, wlow: 54, near: 20 }, {}, { lowKmh: 55 }],
      [{ ...sledder, wlow: 20, near: 58 }, {}, { ridgeKmh: 60 }],
      [{ ...sledder, wlow: 46, near: 46 }, {}, { columnKmh: Infinity }],
    ];
    for (const [c, extra, limits] of cases) {
      const cb = vi.fn(() => kmh(22));
      const lazy = rateStarColumnWithLimits({ ...input(c), ...extra, subInversionWindMps: cb }, PARAMETERISED, true, limits);
      const eager = rateStarColumnWithLimits({ ...input(c), ...extra, subInversionWindMps: kmh(22) }, PARAMETERISED, true, limits);
      expect(cb).not.toHaveBeenCalled();
      expect(lazy).toEqual(eager);
    }
  });

  it('invokes the callback at most once when severe thresholds trigger and matches eager ratings across default and custom limits', () => {
    const triggered: Array<[Case, Parameters<typeof rateStarColumnWithLimits>[3]]> = [
      [{ ...sledder, near: 54 }, undefined],
      [{ ...sledder, near: 20, wlow: 54 }, undefined],
      // Triggers hardLow, hardRidge, and hardColumn simultaneously: callback still runs only once.
      [{ ...sledder, wlow: 54, near: 54 }, undefined],
      // Full-column gale (46 km/h low + 46 km/h aloft) below 50 km/h single-band hard thresholds.
      [{ ...sledder, wlow: 46, near: 46 }, undefined],
      // Custom lowered lowKmh / ridgeKmh / columnKmh limits.
      [{ ...sledder, wlow: 47, near: 20 }, { lowKmh: 45 }],
      [{ ...sledder, wlow: 20, near: 47 }, { ridgeKmh: 45 }],
      [{ ...sledder, wlow: 56, near: 20 }, { lowKmh: 55 }],
      [{ ...sledder, wlow: 40, near: 40 }, { columnKmh: 38 }],
    ];
    for (const [c, limits] of triggered) {
      for (const value of [kmh(22), kmh(36), null]) {
        const cb = vi.fn(() => value);
        const lazyCol = rateStarColumnWithLimits({ ...input(c), subInversionWindMps: cb }, PARAMETERISED, true, limits);
        const eagerCol = rateStarColumnWithLimits({ ...input(c), subInversionWindMps: value }, PARAMETERISED, true, limits);
        expect(cb).toHaveBeenCalledTimes(1);
        expect(lazyCol).toEqual(eagerCol);
        expect(finishStarRating(lazyCol, 0, 0)).toEqual(finishStarRating(eagerCol, 0, 0));
      }
    }
  });
});
