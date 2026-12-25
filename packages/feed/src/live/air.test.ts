import { describe, expect, it } from 'vitest';
import type { PinnedBuild } from '@av/client';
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
import { frameAt } from './frames.ts';

describe('the frame for a moment', () => {
  const build = buildOf({ model: 'gfs', id: 'b', cycle: CYCLE, hours: [1, 2, 3, 6, 9, 12], shown: 3 });
  it('is the nearest one, no further than half its own step', () => {
    expect(frameAt(build, CYCLE + 2.4 * HOUR)).toMatchObject({ id: 'f2', span: 1, shown: true });
    expect(frameAt(build, CYCLE + 7.4 * HOUR)).toMatchObject({ id: 'f6', span: 3, shown: false });
    expect(frameAt(build, CYCLE + 8 * HOUR)).toMatchObject({ id: 'f9' });
  });
  it('is none before the run and after its end', () => {
    expect([frameAt(build, CYCLE - HOUR), frameAt(build, CYCLE + 15 * HOUR)]).toEqual([null, null]);
  });
});

describe('a served hour', () => {
  const build = buildOf({ model: 'gfs', id: 'b', cycle: CYCLE, hours: [1] });
  const when = { at: CYCLE, hour: 14, span: 1, outlook: false };
  it('says everything in metres and metres a second', () => {
    const hour = hourFrom(frameOf('f1'), build, when)!;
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
    /* one pascal a second upwards is about ten centimetres a second */
    expect(hour.levels[0]!.up).toBeCloseTo(0.097, 2);
  });
  it('leaves a gap where the server has none', () => {
    const none = {
      'wind-gust-10m': { status: 'unavailable', value: null },
      visibility: undefined,
      'cape-jkg': undefined
    };
    const hour = hourFrom(frameOf('f1', none), build, when)!;
    expect([hour.gust, hour.sight, hour.cape]).toEqual([null, null, null]);
    expect(hourFrom(frameOf('f1', {}, { profile: undefined }), build, when)).toBeNull();
  });

  describe('passes on what the forecast itself warns of', () => {
    const rated = {
      ...build,
      manifest: {
        ...build.manifest,
        descriptors: { layers: { 'star-rating': { methodId: 'native-star-rating-v19' } } }
      }
    } as unknown as PinnedBuild;
    interface Rating {
      /** null: too dangerous for any star. */
      readonly stars: number | null;
      readonly factor: StarFactor;
      readonly flags?: number;
      readonly checks?: number;
    }
    const risksOf = ({ stars, factor, flags = 0, checks = 0 }: Rating) => {
      const reason = starReasonCode({ status: 'valid', stars: 0, factor, flags, checks })!;
      const layers = {
        'star-rating': stars === null ? { ...valid(0), status: 'hazard' } : valid(stars),
        'star-rating-reason': valid(reason),
        'storm-level': valid(0)
      };
      return hourFrom(frameOf('f1', layers), rated, when)!.risks;
    };
    const NONE = { storm: 0, grows: false, showers: false, wind: 0, lowCloud: false };
    it.each<readonly [string, Rating, Partial<typeof NONE>]>([
      ['nothing', { stars: 4, factor: 'climb' }, {}],
      ['a storm within 30 km', { stars: 1, factor: 'storm-nearby', flags: STAR_FLAG_STORM }, { storm: 1 }],
      ['a storm within 15 km', { stars: null, factor: 'storm-nearby', flags: STAR_FLAG_STORM }, { storm: 2 }],
      ['showers', { stars: null, factor: 'showers', flags: STAR_FLAG_STORM }, { showers: true }],
      ['little to grow a storm', { stars: 4, factor: 'storms' }, {}],
      ['enough to grow one', { stars: 2.5, factor: 'storms' }, { grows: true }],
      ['unstable air', { stars: 1, factor: 'climb', flags: STAR_FLAG_UNSTABLE }, { grows: true }],
      ['too much wind above', { stars: null, factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT }, { wind: 2 }],
      ['strong wind above', { stars: 3, factor: 'climb', checks: STAR_CHECK_WIND_LOW }, { wind: 1 }],
      ['gusts, which the call checks itself', { stars: 3, factor: 'climb', checks: STAR_CHECK_GUSTS }, {}]
    ])('%s', (_name, rating, risks) => {
      expect(risksOf(rating)).toEqual({ ...NONE, ...risks });
    });
    it('and says so where it did not look', () => {
      expect(hourFrom(frameOf('f1'), rated, when)!.risks).toBeNull();
    });
  });
});
