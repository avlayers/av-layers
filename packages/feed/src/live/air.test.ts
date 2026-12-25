import { describe, expect, it } from 'vitest';
import type { PinnedBuild, PointFrame } from '@av/client';
import {
  STAR_CHECK_GUSTS,
  STAR_CHECK_WIND_ALOFT,
  STAR_CHECK_WIND_LOW,
  STAR_FLAG_STORM,
  STAR_FLAG_UNSTABLE,
  starReasonCode,
  type StarFactor
} from '@av/soaring';
import { buildOf, CYCLE, frameOf, HOUR, valid } from '../../test/served.ts';
import { climbOf, hourFrom } from './air.ts';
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
  const when = { at: CYCLE, hour: 14, rough: false };
  /** The hour from a single frame. */
  const hourOf = (frame: PointFrame, of = build) => hourFrom({ now: frame, next: frame }, of, when);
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
    /* −1 Pa/s is about 10 cm/s upwards */
    expect(hour.levels[0]!.up).toBeCloseTo(0.097, 2);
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
    const hourWith = ({ stars, factor, flags = 0, checks = 0 }: Rating, more = {}) => {
      const reason = starReasonCode({ status: 'valid', stars: 0, factor, flags, checks })!;
      const layers = {
        'star-rating': stars === null ? { ...valid(0), status: 'hazard' } : valid(stars),
        'star-rating-reason': valid(reason),
        'storm-level': valid(0),
        ...more
      };
      return hourOf(frameOf('f1', layers), rated)!;
    };
    const NONE = { storm: 0, grows: false, showers: false, wind: 0, lowCloud: false };
    it.each<readonly [string, Rating, Partial<typeof NONE>]>([
      ['nothing', { stars: 4, factor: 'climb' }, {}],
      ['a storm within 30 km', { stars: 1, factor: 'storm-nearby', flags: STAR_FLAG_STORM }, { storm: 1 }],
      ['a storm within 15 km', { stars: null, factor: 'storm-nearby', flags: STAR_FLAG_STORM }, { storm: 2 }],
      ['showers', { stars: null, factor: 'showers', flags: STAR_FLAG_STORM }, { showers: true }],
      ['rain next source, on a fine grid', { stars: null, factor: 'rain' }, { showers: true }],
      ['little to grow a storm', { stars: 4, factor: 'storms' }, {}],
      ['enough to grow one', { stars: 2.5, factor: 'storms' }, { grows: true }],
      ['unstable air', { stars: 1, factor: 'climb', flags: STAR_FLAG_UNSTABLE }, { grows: true }],
      ['too much wind above', { stars: null, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT }, { wind: 2 }],
      ['strong wind above', { stars: 3, factor: 'climb', checks: STAR_CHECK_WIND_LOW }, { wind: 1 }],
      ['gusts, which the call checks itself', { stars: 3, factor: 'climb', checks: STAR_CHECK_GUSTS }, {}]
    ])('%s', (_name, rating, risks) => {
      expect(hourWith(rating).risks).toEqual({ ...NONE, ...risks });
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
