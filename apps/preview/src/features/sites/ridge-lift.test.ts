import { describe, expect, it } from 'vitest';
import { FIT_CROSS, FIT_OFF, launchFit, launchOff } from './launch-fit';
import { RIDGE_HEIGHTS, RIDGE_TUNING, ridgeLift, soarable, type RidgeHour } from './ridge-lift';
import type { RidgeTerrain } from './ridge-terrain';

/** A 100 m west-facing escarpment at 30°, crest 100 m MSL, on 50 m model ground: the crest reads 50 m above it. */
const cliff: RidgeTerrain = { zc: 100, coast: false, faces: [{ alphaDeg: 270, thetaDeg: 30, reliefM: 100 }] };
const knife: RidgeTerrain = { zc: 100, coast: false, faces: [{ alphaDeg: 90, thetaDeg: 30, reliefM: 100 }, { alphaDeg: 270, thetaDeg: 30, reliefM: 100 }] };
const W_GOOD = { wind: 2 << 12 | 1 << 10 | 1 << 14 };
const w = (kmh: number, fromDeg = 270) => ({ mps: kmh / 3.6, fromDeg });
/** `kmh` from `from` at 10 m and every map height unless `at` (by height AGL) says otherwise. */
function hour(kmh: number, from = 270, extra: Partial<RidgeHour> = {}, at: (agl: number) => { mps: number; fromDeg: number } | null | undefined = () => undefined): RidgeHour {
  return {
    modelTerrainM: 50, ground: w(kmh, from), aloft: RIDGE_HEIGHTS.map(z => { const x = at(z); return x === undefined ? w(kmh, from) : x; }),
    gustKmh: kmh + 5, stars: null, night: false, wet: false, spreadK: 8, lowCloudPct: null, cloudBaseM: null, pblAglM: null, ...extra
  };
}

describe('ridgeLift', () => {
  it('soars on-slope wind, and names the face', () => {
    expect(ridgeLift(cliff, hour(18))).toMatchObject({ soarable: true, reason: null, faceDeg: 270, compressed: false });
    expect(ridgeLift(cliff, hour(18))!.onSlopeKmh).toBeCloseTo(18, 5);
  });

  it.each([
    ['cross-slope', hour(18, 180), 'dir'],
    ['40° off at the crest is still on', hour(18, 230), null],
    ['41° off at the crest', hour(18, 229), 'dir'],
    ['lee', hour(18, 90), 'dir'],
    ['weak', hour(10), 'weak'],
    ['a reversal in the band', hour(18, 270, {}, z => z === 250 ? w(18, 90) : undefined), 'dir'],
    ['a veer past 60° in the band', hour(18, 270, {}, z => z === 250 ? w(18, 200) : undefined), 'dir'],
    ['18 km/h at the crest, 30 km/h 250 m up', hour(18, 270, {}, z => z >= 250 ? w(30) : undefined), 'strong'],
    ['30 km/h only above the band', hour(18, 270, {}, z => z >= 500 ? w(30) : undefined), null],
    ['24 km/h', hour(24), 'strong'],
    ['23.9 km/h', hour(23.9), null],
    ['night', hour(18, 270, { night: true }), 'night'],
    ['rain', hour(18, 270, { wet: true }), 'wet'],
    ['a 1 K spread', hour(18, 270, { spreadK: 1 }), 'cloud'],
    ['a 1.5 K spread inland', hour(18, 270, { spreadK: 1.5 }), null],
    ['low cloud based under the crest', hour(18, 270, { lowCloudPct: 70, cloudBaseM: 150 }), 'cloud'],
    ['low cloud of unknown base', hour(18, 270, { lowCloudPct: 70 }), 'cloud'],
    ['low cloud based 100 m over the crest', hour(18, 270, { lowCloudPct: 70, cloudBaseM: 200 }), null],
    ['broken low cloud based under the crest', hour(18, 270, { lowCloudPct: 50, cloudBaseM: 150 }), null],
    ['2 stars and 21 km/h', hour(21, 270, { stars: 2 }), 'rough'],
    ['1.5 stars and 21 km/h', hour(21, 270, { stars: 1.5 }), null],
    ['2 stars and 19 km/h', hour(19, 270, { stars: 2 }), null],
    ['a 30 km/h gust', hour(18, 270, { gustKmh: 30 }), 'gust'],
    ['a 29.9 km/h gust', hour(18, 270, { gustKmh: 29.9 }), null]
  ] as const)('%s', (_, input, reason) => {
    expect(ridgeLift(cliff, input)?.reason).toBe(reason);
  });

  it('checks the coast more strictly for fog', () => {
    expect(ridgeLift({ ...cliff, coast: true }, hour(18, 270, { spreadK: 1.5 }))?.reason).toBe('cloud');
    expect(ridgeLift({ ...cliff, coast: true }, hour(18, 270, { spreadK: 2.1 }))?.reason).toBe(null);
  });

  it('raises the minimum on gentle and low faces, and takes tuned constants', () => {
    const at = (thetaDeg: number, reliefM: number, kmh: number) => ridgeLift({ zc: 100, coast: false, faces: [{ alphaDeg: 270, thetaDeg, reliefM }] }, hour(kmh))?.reason;
    expect([at(25, 100, 13.01), at(25, 100, 12.9)]).toEqual([null, 'weak']);
    expect([at(10, 100, 18.21), at(10, 100, 18.1)]).toEqual([null, 'weak']);
    expect([at(60, 100, 10.41), at(60, 100, 10.3)]).toEqual([null, 'weak']);
    expect([at(25, 59, 16.01), at(25, 59, 15.9), at(25, 60, 13.01)]).toEqual([null, 'weak', null]);
    expect(ridgeLift(cliff, hour(22), { ...RIDGE_TUNING, maxKmh: 20 })?.reason).toBe('strong');
    expect(ridgeLift(cliff, hour(10), { ...RIDGE_TUNING, minKmh: 8 })?.reason).toBe(null);
    expect(ridgeLift(cliff, hour(24, 215), { ...RIDGE_TUNING, maxKmh: 30, crestDeg: 60 })?.reason).toBe(null);
    expect(ridgeLift(cliff, hour(18, 270, { lowCloudPct: 70 }), { ...RIDGE_TUNING, lowCloudPct: 80 })?.reason).toBe(null);
  });

  it('lowers the maximum by 20% when the boundary-layer top sits within one relief above the crest', () => {
    // Crest 50 m above model ground, relief 100 m: compression for a top from 50 to 150 m.
    expect(ridgeLift(cliff, hour(21, 270, { pblAglM: 120 }))).toMatchObject({ reason: 'strong', compressed: true });
    expect(ridgeLift(cliff, hour(19, 270, { pblAglM: 120 }))).toMatchObject({ reason: null, compressed: true });
    expect(ridgeLift(cliff, hour(21, 270, { pblAglM: 151 }))).toMatchObject({ reason: null, compressed: false });
    expect(ridgeLift(cliff, hour(21, 270, { pblAglM: 40 }))).toMatchObject({ compressed: false });
    expect(ridgeLift(cliff, hour(21))).toMatchObject({ compressed: false });
  });

  it('clamps the crest to 20–500 m above model ground, and takes 20 m without model ground', () => {
    // 10 km/h at 10 m rising to 20 km/h at 20 m: a crest below 20 m reads 20 km/h.
    const shear = hour(20, 270, {}, () => undefined);
    const low = { ...shear, ground: w(10) };
    expect(ridgeLift({ ...cliff, zc: 55 }, low)!.onSlopeKmh).toBeCloseTo(20, 5);
    expect(ridgeLift(cliff, { ...low, modelTerrainM: null })!.onSlopeKmh).toBeCloseTo(20, 5);
    expect(ridgeLift({ zc: 900, coast: false, faces: cliff.faces }, hour(18, 270, {}, z => z === 500 ? w(14) : undefined))!.onSlopeKmh).toBeCloseTo(14, 5);
  });

  it('interpolates between map heights and needs every height up to the band top', () => {
    // Crest 50 m: (50 − 20) / 80 of the way from 20 m (10 km/h) to 100 m (26 km/h).
    const ramp = hour(14, 270, {}, z => z === 20 ? w(10) : z === 100 ? w(26) : z <= 1000 ? w(14) : undefined);
    expect(ridgeLift(cliff, ramp)!.onSlopeKmh).toBeCloseTo(10 + 16 * 0.375, 5);
    // The band reaches 350 m: a missing 500 m is bridged from 750 m; nothing above 250 m leaves it unread.
    expect(ridgeLift(cliff, hour(18, 270, {}, z => z === 500 ? null : undefined))).not.toBeNull();
    expect(ridgeLift(cliff, hour(18, 270, {}, z => z >= 500 ? null : undefined))).toBeNull();
  });

  it('uses the face the wind blows onto at a knife-edge', () => {
    expect(ridgeLift(knife, hour(18, 90))).toMatchObject({ soarable: true, faceDeg: 90 });
    expect(ridgeLift(knife, hour(18, 270))).toMatchObject({ soarable: true, faceDeg: 270 });
    expect(ridgeLift(knife, hour(18, 0))).toMatchObject({ reason: 'dir' });
  });
});

describe('soarable', () => {
  const h = hour(18), pass = ridgeLift(cliff, h)!, aloft = w(18);
  it('needs the rule to pass, gust and wind aloft read, and launch fit not off', () => {
    expect([
      soarable(W_GOOD, h, aloft, pass), soarable(W_GOOD, h, null, pass), soarable(W_GOOD, { ...h, gustKmh: null }, aloft, pass), soarable(W_GOOD, h, w(36), pass),
      soarable(W_GOOD, h, aloft, null), soarable(W_GOOD, h, aloft, ridgeLift(cliff, hour(10)))
    ]).toEqual([true, false, false, false, false, false]);
  });

  it('reads the face where the catalogue only lists the wind as possible', () => {
    // W_GOOD: W good, SW and NW possible. 300° is NW: launch fit says cross; the 270° face takes it at 30° off.
    const nw = hour(18, 300);
    expect(launchFit(W_GOOD, nw.ground, w(18, 300), nw.gustKmh)).toBe(FIT_CROSS);
    expect(soarable(W_GOOD, nw, w(18, 300), ridgeLift(cliff, nw))).toBe(true);
  });

  it('is never soarable where launch fit is off', () => {
    const at = (kmh: number, fromDeg: number) => ({ mps: kmh / 3.6, fromDeg });
    const grid = [0, 5, 9, 12, 18, 22, 27, 30, 36].flatMap(kmh => [0, 90, 180, 250, 270, 290].map(from => at(kmh, from)));
    let count = 0;
    for (const ground of grid) for (const aloft of [at(10, 270), at(20, 90), at(36, 270)]) for (const gust of [null, 25, 36]) {
      const input = hour(ground.mps * 3.6, ground.fromDeg, { gustKmh: gust }), yes = soarable(W_GOOD, input, aloft, ridgeLift(cliff, input));
      if (launchFit(W_GOOD, ground, aloft, gust) === FIT_OFF) expect(yes).toBe(false);
      if (launchOff(W_GOOD, ground, aloft, gust)) expect(yes).toBe(false);
      count += +yes;
    }
    expect(count).toBeGreaterThan(0);
  });
});
