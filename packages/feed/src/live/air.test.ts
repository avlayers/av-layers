import { describe, expect, it } from 'vitest';
import type { PinnedBuild, PointFrame } from '@av/client';
import { RULES, type Risks } from '@av/sky';
import {
  STAR_CHECK_BOUNDARY_INCOMPLETE,
  STAR_CHECK_GUSTS,
  STAR_CHECK_HAZARD_INPUT_MISSING,
  STAR_CHECK_WIND_ALOFT,
  STAR_CHECK_WIND_LOW,
  STAR_CHECK_WIND_PROFILE_MISSING,
  STAR_FLAG_STORM,
  STAR_FLAG_UNSTABLE,
  STAR_FLAG_WET,
  STAR_RATING_PARAMETERS,
  starReasonCode,
  type StarFactor
} from '@av/soaring';
import { buildOf, CYCLE, frameOf, HOUR, valid } from '../../test/served.ts';
import { bandsFrom, climbOf, hourFrom } from './air.ts';
import { momentIn } from './frames.ts';

/** Hourly frames, then every three hours. */
const steps = buildOf({ model: 'gfs', id: 'b', cycle: CYCLE, hours: [1, 2, 3, 6, 9, 12, 24], shown: 3 });
describe('the frames of a moment', () => {
  const at = (hours: number) => {
    const moment = momentIn(steps, CYCLE + hours * HOUR);
    return moment && [moment.now.id, moment.next.id];
  };
  it('are the same at a full hour', () => {
    expect([at(2), at(6)]).toEqual([
      ['f2', 'f2'],
      ['f6', 'f6']
    ]);
  });
  it('are the nearest one for the air, and the next one for precipitation', () => {
    expect([2.4, 2.5, 4, 5, 7.4].map(at)).toEqual([
      ['f2', 'f3'],
      ['f3', 'f3'],
      ['f3', 'f6'],
      ['f6', 'f6'],
      ['f6', 'f9']
    ]);
  });
  it('are null before the run, after its end and in gaps', () => {
    expect([at(0), at(0.5), at(24.5), at(18)]).toEqual([null, ['f1', 'f1'], null, null]);
  });
});

describe('an hour from the API', () => {
  const build = buildOf({ model: 'gfs', id: 'b', cycle: CYCLE, hours: [1] });
  const when = { at: CYCLE, hour: 14, validAt: CYCLE, rough: null };
  /** The hour from a single frame, or between two. */
  const hourOf = (now: PointFrame, of = build, next = now) => hourFrom({ now, next }, of, when);
  it('is converted to m and m/s', () => {
    const hour = hourOf(frameOf('f1'))!;
    expect(hour).toMatchObject({
      ground: 1000,
      temp: 20,
      u: -2,
      gust: 6,
      rain: 0,
      cover: { all: 0.4, low: 0.3, mid: null },
      lift: { base: 2600, top: 2600, clouds: 'cumulus' }
    });
    expect(hour.lift.climb).toBeCloseTo(climbOf(1.8), 9);
    expect(climbOf(1.8)).toBeCloseTo(2.44, 1);
    expect([climbOf(0), climbOf(0.5)]).toEqual([0, 0]);
    /* −1 Pa/s is about 10 cm/s upwards */
    expect(hour.levels[0]!.up).toBeCloseTo(0.097, 2);
  });
  it('has the distances of storms that the guide names', () => {
    const { stormDilationRadiusM, stormRingRadiusM } = STAR_RATING_PARAMETERS;
    expect([RULES.stormNear, RULES.stormAround]).toEqual([stormDilationRadiusM, stormRingRadiusM]);
  });
  it('has thermals with or without clouds if the condensation level is missing', () => {
    const none = { status: 'unavailable', value: null } as const;
    const kindOf = (velocity: number, lcl = none) =>
      hourOf(frameOf('f1', { 'surface-lcl-msl': lcl, 'thermal-velocity': valid(velocity) }, { derived: null }))!.lift
        .clouds;
    expect([kindOf(2), kindOf(0)]).toEqual([null, 'none']);
  });
  it('has sheared lift by the ratio of the API, and leaves it open without one', () => {
    const tornAt = (buoyancyShearRatio?: number, rain = 0): boolean | undefined => {
      const { derived } = frameOf('f1');
      const change = { derived: { ...derived!, buoyancyShearRatio } } as unknown as Partial<PointFrame>;
      return hourOf(frameOf('f1', { 'precip-rate': valid(rain) }, change))!.lift.torn;
    };
    const { shearRatio } = RULES;
    expect([shearRatio, shearRatio + 0.01].map(ratio => tornAt(ratio))).toEqual([true, false]);
    expect([tornAt(shearRatio, 1), tornAt()]).toEqual([false, undefined]);
  });
  it('has null for missing values', () => {
    const none = {
      'wind-gust-10m': { status: 'unavailable', value: null },
      visibility: undefined,
      'cape-jkg': undefined
    };
    const hour = hourOf(frameOf('f1', none))!;
    expect([hour.gust, hour.sight, hour.cape]).toEqual([null, null, null]);
    expect(hourOf(frameOf('f1', {}, { profile: undefined }))).toBeNull();
  });
  it('has no levels below the ground of the model', () => {
    const { profile } = frameOf('f1');
    const [level] = profile!.levels;
    const levels = [990, 996, 1200].map(heightM => ({ ...level!, heightM }));
    const hour = hourOf(frameOf('f1', {}, { profile: { ...profile, levels } }))!;
    expect(hour.levels.map(({ z }) => z)).toEqual([996, 1200]);
  });
  it('has the storm energy of its parcel, on the scale of the rating', () => {
    const definition = { kind: 'cape', parcel: 'mixed-layer' };
    const layers = { ...build.manifest.descriptors.layers, 'cape-jkg': { definition } };
    const mixed = { ...build, manifest: { ...build.manifest, descriptors: { layers } } } as unknown as PinnedBuild;
    expect(hourOf(frameOf('f1'), mixed)!.cape).toBe(100 * STAR_RATING_PARAMETERS.mixedLayerCapeFactor);
    expect(hourOf(frameOf('f1'))!.cape).toBe(100);
  });
  it('has the cloud heights of its model, or usual ones', () => {
    const bandsOf = (model: string, ground: number, pressure?: number) => {
      const { low, mid } = bandsFrom(buildOf({ model, id: 'b', cycle: CYCLE, hours: [1] }), ground, pressure);
      return [low, mid].map(z => Math.round(z / 100) * 100);
    };
    /* 642 and 350 hPa, also over a high ground */
    expect([bandsOf('gfs', 500), bandsOf('gfs', 4100)]).toEqual([
      [3700, 8100],
      [3700, 8100]
    ]);
    /* 0.8 and 0.4 of the pressure at the ground */
    expect([bandsOf('icon-eu', 0, 1013), bandsOf('icon-eu', 0), bandsOf('icon-eu', 2000)]).toEqual([
      [1800, 7100],
      [1800, 7100],
      [3800, 8800]
    ]);
    expect([bandsOf('hrdps', 800), bandsOf('hrdps', 2300)]).toEqual([
      [2800, 6800],
      [4300, 8300]
    ]);
  });
  it('has the rain and the gusts of the interval that the next frame ends', () => {
    const now = frameOf('f3', { 'precip-rate': valid(2), 'wind-gust-10m': valid(4), 'sfc-temp-c': valid(18) });
    const next = frameOf('f6', { 'precip-rate': valid(0), 'wind-gust-10m': valid(9), 'sfc-temp-c': valid(25) });
    expect(hourFrom({ now, next }, build, when)).toMatchObject({ rain: 0, gust: 9, temp: 18 });
  });

  describe('has the hazard checks of the forecast', () => {
    const rated = {
      ...build,
      manifest: {
        ...build.manifest,
        descriptors: { layers: { 'star-rating': { methodId: 'native-star-rating-v19' } } }
      }
    } as unknown as PinnedBuild;
    interface Rating {
      /** null: excluded by the hazard checks. */
      readonly stars: number | null;
      readonly factor: StarFactor;
      readonly flags?: number;
      readonly checks?: number;
    }
    const frameWith = ({ stars, factor, flags = 0, checks = 0 }: Rating, more = {}) => {
      const reason = starReasonCode({ status: 'valid', stars: 0, factor, flags, checks })!;
      return frameOf('f1', {
        'star-rating': stars === null ? { ...valid(0), status: 'hazard' } : valid(stars),
        'star-rating-reason': valid(reason),
        'storm-level': valid(0),
        ...more
      });
    };
    const hourWith = (rating: Rating, more = {}) => hourOf(frameWith(rating, more), rated)!;
    const NONE: Risks = { storm: 0, grows: false, showers: 0, gust: 0, wind: 0, lowCloud: false };
    it.each<readonly [string, Rating, Partial<Risks>]>([
      ['nothing', { stars: 4, factor: 'climb' }, {}],
      ['a storm within 30 km', { stars: 1, factor: 'storm-nearby', flags: STAR_FLAG_STORM }, { storm: 1 }],
      ['a storm within 15 km', { stars: null, factor: 'storm-nearby', flags: STAR_FLAG_STORM }, { storm: 2 }],
      ['showers', { stars: null, factor: 'showers', flags: STAR_FLAG_STORM }, { showers: 2 }],
      ['rain next source, on a fine grid', { stars: null, factor: 'rain' }, { showers: 2 }],
      ['light rain nearby', { stars: 1, factor: 'rain', flags: STAR_FLAG_WET }, { showers: 1 }],
      ['little to grow a storm', { stars: 4, factor: 'storms' }, {}],
      ['enough to grow one', { stars: 2.5, factor: 'storms' }, { grows: true }],
      ['unstable air', { stars: 1, factor: 'climb', flags: STAR_FLAG_UNSTABLE }, { grows: true }],
      ['too much wind above', { stars: null, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT }, { wind: 2 }],
      ['strong wind above', { stars: 3, factor: 'climb', checks: STAR_CHECK_WIND_LOW }, { wind: 1 }],
      [
        'wind that is partly unknown',
        { stars: 3, factor: 'climb', checks: STAR_CHECK_WIND_PROFILE_MISSING },
        { wind: null }
      ],
      ['too strong gusts', { stars: null, factor: 'gusts', checks: STAR_CHECK_GUSTS }, { gust: 2 }],
      ['strong gusts', { stars: 3, factor: 'climb', checks: STAR_CHECK_GUSTS }, { gust: 1 }],
      ['the edge of the grid', { stars: 4, factor: 'climb', checks: STAR_CHECK_BOUNDARY_INCOMPLETE }, { storm: null }],
      [
        'too strong gusts, without the values for storms',
        { stars: null, factor: 'gusts', checks: STAR_CHECK_GUSTS | STAR_CHECK_HAZARD_INPUT_MISSING },
        { gust: 2, storm: null }
      ]
    ])('%s', (_name, rating, risks) => {
      expect(hourWith(rating).risks).toEqual({ ...NONE, ...risks });
    });
    it('leaves out rain and strong gusts at the place itself, which have checks of their own', () => {
      const rain = { stars: null, factor: 'rain' } as const;
      const gusts = { stars: 3, factor: 'climb', checks: STAR_CHECK_GUSTS } as const;
      expect(hourWith(rain, { 'precip-rate': valid(3) }).risks).toEqual(NONE);
      expect(hourWith(gusts, { 'wind-gust-10m': valid(11) }).risks).toEqual(NONE);
    });
    it('takes storms, showers and gusts from the next frame, and the rest from the nearest', () => {
      const wind = frameWith({ stars: null, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT });
      const gusts = frameWith({ stars: null, factor: 'gusts', checks: STAR_CHECK_GUSTS });
      const unrated = frameOf('f1');
      const between = (now: PointFrame, next: PointFrame) => hourOf(now, rated, next)!.risks;
      expect(between(wind, gusts)).toEqual({ ...NONE, wind: 2, gust: 2 });
      expect(between(gusts, wind)).toEqual(NONE);
      expect(between(unrated, gusts)).toEqual({ ...NONE, gust: 2, wind: null });
      expect(between(wind, unrated)).toEqual({ ...NONE, wind: 2, storm: null });
    });
    it('keeps a hazard if the next frame has no rating', () => {
      const storm = frameWith({ stars: null, factor: 'storm-nearby', flags: STAR_FLAG_STORM });
      const gusts = frameWith({ stars: null, factor: 'gusts', checks: STAR_CHECK_GUSTS });
      const then = (now: PointFrame) => hourOf(now, rated, frameOf('f1'))!.risks;
      expect([then(storm), then(gusts)]).toEqual([
        { ...NONE, storm: 2 },
        { ...NONE, gust: 2, storm: null }
      ]);
    });
    it('has half stars, and none with a hazard, strong gusts or rain', () => {
      const good = { stars: 2.75, factor: 'climb' } as const;
      const stars = [
        hourWith(good),
        hourWith({ stars: null, factor: 'rain' }),
        hourWith(good, { 'wind-gust-10m': valid(15) }),
        hourWith(good, { 'precip-rate': valid(3) })
      ].map(hour => hour.stars);
      expect(stars).toEqual([2.5, 0, 0, 0]);
    });
    it('has null for hazard checks that were not made', () => {
      expect(hourOf(frameOf('f1'), rated)!.risks).toBeNull();
    });
  });
});
