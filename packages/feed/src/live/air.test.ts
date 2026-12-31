import { describe, expect, it } from 'vitest';
import {
  copyFieldChunk,
  fieldValue,
  validateFieldChunk,
  type FieldMosaic,
  type PinnedBuild,
  type PointFrame
} from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { LAYERS, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import {
  FIELD_CELL_BYTES,
  FIELD_CHUNK_BYTES,
  FIELD_ENCODINGS,
  FIELD_TILE_SIZE,
  toBytePlanes
} from '@av/contracts/wind-data';
import { call, checkOf, DEFAULT_LIMITS, facts, SIGHT, xy, type Spot } from '@av/pilot';
import { RULES, type Risks } from '@av/air';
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
  SURFACE_VISIBILITY_BANDS_M,
  type StarFactor
} from '@av/soaring';
import { buildOf, CYCLE, frameOf, HOUR, valid } from '../../test/served.ts';
import { bandsFrom, climbOf, hourFrom } from './air.ts';
import { momentIn } from './frames.ts';
import { lowest } from './maps/tiles.ts';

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
  const when = { at: CYCLE + HOUR, hour: 14, validAt: CYCLE + HOUR, rough: null };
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
  it('has no rain and gusts in the hours that a step of 3 h with values of 1 h leaves out', () => {
    const values = { 'precip-rate': valid(0), 'wind-gust-10m': valid(9), 'sfc-temp-c': valid(18) };
    const hoursOf = (intervalHours?: number) => {
      const run = buildOf({
        model: 'gfs',
        id: 'b',
        cycle: CYCLE,
        hours: [72, 75, 78],
        ...(intervalHours && { intervalHours })
      });
      return [73, 74, 75, 76.5, 77.5, 78].map(hours => {
        const ms = CYCLE + hours * HOUR;
        const moment = momentIn(run, ms)!;
        const frames = { now: frameOf(moment.now.id, values), next: frameOf(moment.next.id, values) };
        const { rain, gust, temp } = hourFrom(frames, run, { ...when, at: ms })!;
        return [rain, gust, temp];
      });
    };
    const [known, unknown] = [
      [0, 9, 18],
      [null, null, 18]
    ];
    expect(hoursOf(1)).toEqual([unknown, unknown, known, unknown, known, known]);
    expect(hoursOf()).toEqual(Array(6).fill(known));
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
    it('keeps them where the hour does not show the rain and gusts of the frame', () => {
      const run = buildOf({ model: 'gfs', id: 'b', cycle: CYCLE, hours: [72, 75], intervalHours: 1 });
      const { layers } = run.manifest.descriptors;
      const star = { 'star-rating': { methodId: 'native-star-rating-v19' } };
      const tail = {
        ...run,
        manifest: { ...run.manifest, descriptors: { ...run.manifest.descriptors, layers: { ...layers, ...star } } }
      };
      const frame = (rating: Rating, more: object) => ({ ...frameWith(rating, more), id: 'f75' });
      const at = (rating: Rating, more: object, hours: number) =>
        hourFrom({ now: frame(rating, more), next: frame(rating, more) }, tail as unknown as PinnedBuild, {
          ...when,
          at: CYCLE + hours * HOUR
        })!.risks;
      const rain = { stars: null, factor: 'rain' } as const;
      const gusts = { stars: 3, factor: 'climb', checks: STAR_CHECK_GUSTS } as const;
      expect([at(rain, { 'precip-rate': valid(5) }, 73), at(rain, { 'precip-rate': valid(5) }, 75)]).toEqual([
        { ...NONE, showers: 2 },
        NONE
      ]);
      expect([at(gusts, { 'wind-gust-10m': valid(11) }, 73), at(gusts, { 'wind-gust-10m': valid(11) }, 75)]).toEqual([
        { ...NONE, gust: 1 },
        NONE
      ]);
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

  it('keeps surface visibility unmodified through profile and field-tile round trips', () => {
    const { scale, offset } = FIELD_ENCODINGS.visibility!;
    const grid: Grid = {
      kind: 'regular-latlon',
      lon0: 11,
      lat0: 47,
      dx: 0.1,
      dy: 0.1,
      width: FIELD_TILE_SIZE,
      height: FIELD_TILE_SIZE,
      earthRadiusM: 6_371_229,
      wrapLongitude: false
    };
    const spotAt = (alt: number): Spot => ({
      id: 'test-launch',
      name: 'Test launch',
      area: 'Alps',
      lat: 47,
      lon: 11,
      at: xy(47, 11),
      alt,
      sectors: [2, 2, 2, 2, 2, 2, 2, 2],
      flat: false,
      faces: 180,
      kind: 'launch',
      closed: false,
      guessed: false
    });
    const samples: readonly (number | null)[] = [0, 1480, 1486, 1499, 1500, 4951, 4999, 5000, null];
    const cells = new Uint8Array(FIELD_CHUNK_BYTES);
    const view = new DataView(cells.buffer);
    samples.forEach((metres, i) => {
      const pos = i * FIELD_CELL_BYTES;
      if (metres === null) {
        view.setUint16(pos, 0, true);
        view.setUint8(pos + 2, STATUS_UNAVAILABLE);
      } else {
        view.setUint16(pos, Math.round(metres * scale) + offset, true);
        view.setUint8(pos + 2, STATUS_VALID);
      }
    });
    const mosaic: FieldMosaic = {
      buildId: 'b',
      frame: 'f1',
      layer: 'visibility',
      stride: 1,
      originX: 0,
      originY: 0,
      width: FIELD_TILE_SIZE,
      height: FIELD_TILE_SIZE,
      scale,
      offset,
      values: new Uint16Array(FIELD_TILE_SIZE ** 2),
      flags: new Uint8Array(FIELD_TILE_SIZE ** 2),
      bytes: FIELD_CHUNK_BYTES,
      release() {}
    };
    copyFieldChunk(
      mosaic,
      { slot: 0, x: 0, y: 0, columns: FIELD_TILE_SIZE, rows: FIELD_TILE_SIZE },
      validateFieldChunk(toBytePlanes(cells, FIELD_CELL_BYTES))
    );
    const tileReader = lowest({ mosaic, grid, reduction: LAYERS.visibility });
    for (const [i, metres] of samples.entries()) {
      expect(fieldValue(mosaic, i)).toBe(metres);
      expect(tileReader(47, 11 + i * 0.1)).toBe(metres);
      const layer = metres === null ? { status: 'unavailable' as const, value: null } : valid(metres);
      const hour = hourOf(frameOf('f1', { visibility: layer }))!;
      expect(hour.sight).toBe(metres);
      for (const up of [300, 301] as const) {
        const spot = spotAt(hour.ground + up);
        const sight = checkOf(call(facts(hour, spot), spot, DEFAULT_LIMITS), ['sight'])!;
        let expected: 'ok' | 'care' | 'no' = 'ok';
        if (metres !== null && metres < SURFACE_VISIBILITY_BANDS_M.reduced) {
          expected = metres < SURFACE_VISIBILITY_BANDS_M.veryLow && up <= SIGHT.near ? 'no' : 'care';
        }
        expect(sight.verdict, `metres=${metres} up=${up}`).toBe(expected);
        expect(sight.value, `metres=${metres} up=${up}`).toBe(metres ?? undefined);
      }
    }
  });
});
