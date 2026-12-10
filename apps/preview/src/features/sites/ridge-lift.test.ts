import { describe, expect, it } from 'vitest';
import { FIT_OFF, launchFit, launchOff } from './launch-fit';
import { ridgeLift, type RidgeHour, type RidgeLevel } from './ridge-lift';
import type { RidgeTerrain } from './ridge-terrain';

/** A 100 m west-facing escarpment at 30°, crest 100 m MSL. */
const cliff: RidgeTerrain = { zc: 100, coast: false, faces: [{ alphaDeg: 270, thetaDeg: 30, reliefM: 100 }] };
const knife: RidgeTerrain = { zc: 200, coast: false, faces: [{ alphaDeg: 90, thetaDeg: 30, reliefM: 100 }, { alphaDeg: 270, thetaDeg: 30, reliefM: 100 }] };
const W_GOOD = { wind: 2 << 12 | 1 << 10 | 1 << 14 };
const HEIGHTS = [120, 180, 250, 400, 600, 900, 1200];
const uv = (kmh: number, from: number) => ({ uMps: -kmh / 3.6 * Math.sin(from * Math.PI / 180), vMps: -kmh / 3.6 * Math.cos(from * Math.PI / 180) });
/** A standard-lapse profile on 50 m model terrain, `kmh` from `from` at every height unless `at` says otherwise. */
function hour(kmh: number, from = 270, extra: Partial<RidgeHour> = {}, at: (z: number) => Partial<RidgeLevel> = () => ({})): RidgeHour {
  return {
    modelTerrainM: 50, wind10m: { mps: kmh / 3.6, fromDeg: from }, gustKmh: kmh + 5, stars: null, night: false, wet: false, lowCloudPct: null, cloudBaseM: null,
    levels: HEIGHTS.map(z => ({ heightM: z, pressureHpa: 1013.25 - z / 8.3, temperatureC: 20 - 0.0065 * z, dewPointC: 10 - 0.002 * z, ...uv(kmh, from), ...at(z) })),
    ...extra
  };
}

describe('ridgeLift', () => {
  it('soars on-slope wind, and names the face', () => {
    expect(ridgeLift(cliff, {}, hour(18))).toMatchObject({ soarable: true, reason: null, faceDeg: 270, compressed: false });
    expect(ridgeLift(cliff, {}, hour(18))!.onSlopeKmh).toBeCloseTo(18, 5);
    expect(ridgeLift(cliff, W_GOOD, hour(18, 250))).toMatchObject({ soarable: true });
  });

  it.each([
    ['cross-slope', hour(18, 180), 'dir'],
    ['40° off at the crest is still on', hour(18, 230), null],
    ['41° off at the crest', hour(18, 229), 'dir'],
    ['lee', hour(18, 90), 'dir'],
    ['weak', hour(10), 'weak'],
    ['a reversal in the band', hour(18, 270, {}, z => z >= 250 && z < 600 ? uv(18, 90) : {}), 'dir'],
    ['a veer past 60° in the band', hour(18, 270, {}, z => z === 250 ? uv(18, 200) : {}), 'dir'],
    ['22 km/h at the crest, 30 km/h 300 m up', hour(22, 270, {}, z => z >= 400 ? uv(30, 270) : {}), 'strong'],
    ['24 km/h', hour(24), 'strong'],
    ['23.9 km/h', hour(23.9), null],
    ['night', hour(18, 270, { night: true }), 'night'],
    ['rain', hour(18, 270, { wet: true }), 'wet'],
    ['a 0.5 K spread at the crest', hour(18, 270, {}, z => z === 120 ? { dewPointC: 20 - 0.0065 * z - 0.5 } : {}), 'cloud'],
    ['a 1.5 K spread inland', hour(18, 270, {}, z => z === 120 ? { dewPointC: 20 - 0.0065 * z - 1.5 } : {}), null],
    ['a saturated layer 150 m over the crest', hour(18, 270, {}, z => z === 250 ? { dewPointC: 20 - 0.0065 * z } : {}), 'cloud'],
    ['low cloud based under the crest', hour(18, 270, { lowCloudPct: 70, cloudBaseM: 150 }), 'cloud'],
    ['low cloud of unknown base', hour(18, 270, { lowCloudPct: 70 }), 'cloud'],
    ['low cloud based 150 m over the crest', hour(18, 270, { lowCloudPct: 70, cloudBaseM: 250 }), null],
    ['broken low cloud based under the crest', hour(18, 270, { lowCloudPct: 50, cloudBaseM: 150 }), null],
    ['2 stars and 21 km/h', hour(21, 270, { stars: 2 }), 'rough'],
    ['1.5 stars and 21 km/h', hour(21, 270, { stars: 1.5 }), null],
    ['2 stars and 19 km/h', hour(19, 270, { stars: 2 }), null],
    ['a 30 km/h gust', hour(18, 270, { gustKmh: 30 }), 'gust'],
    ['a 36 km/h gust', hour(18, 270, { gustKmh: 36 }), 'off']
  ] as const)('%s', (_, input, reason) => {
    expect(ridgeLift(cliff, {}, input)?.reason).toBe(reason);
  });

  it('turns off a tailwind at a sourced launch, as the map disc does', () => {
    expect(ridgeLift(cliff, W_GOOD, hour(12, 90))?.reason).toBe('off');
  });

  it('checks the coast more strictly for fog', () => {
    const spread = hour(18, 270, {}, z => z === 120 ? { dewPointC: 20 - 0.0065 * z - 1.5 } : {});
    expect(ridgeLift({ ...cliff, coast: true }, {}, spread)?.reason).toBe('cloud');
    expect(ridgeLift(cliff, {}, hour(18, 270, {}, z => z === 400 ? { dewPointC: 20 - 0.0065 * z } : {}))?.reason).toBe(null);
  });

  it('raises the minimum on gentle and low faces', () => {
    const at = (thetaDeg: number, reliefM: number, kmh: number) => ridgeLift({ zc: 100, coast: false, faces: [{ alphaDeg: 270, thetaDeg, reliefM }] }, {}, hour(kmh))?.reason;
    expect([at(25, 100, 13.01), at(25, 100, 12.9)]).toEqual([null, 'weak']);
    expect([at(10, 100, 18.21), at(10, 100, 18.1)]).toEqual([null, 'weak']);
    expect([at(60, 100, 10.41), at(60, 100, 10.3)]).toEqual([null, 'weak']);
    expect([at(25, 59, 16.01), at(25, 59, 15.9), at(25, 60, 13.01)]).toEqual([null, 'weak', null]);
  });

  it('lowers the maximum by 20% under an inversion just above the crest', () => {
    // 21 km/h on a 100 m crest with a 3 K inversion 80 m above it.
    const warm = (pressureHpa: (z: number) => number | null) => hour(21, 270, {}, z => ({ pressureHpa: pressureHpa(z), ...(z === 180 ? { temperatureC: 22 } : {}) }));
    expect(ridgeLift(cliff, {}, hour(21))).toMatchObject({ reason: null, compressed: false });
    expect(ridgeLift(cliff, {}, warm(z => 1013.25 - z / 8.3))).toMatchObject({ reason: 'strong', compressed: true });
    expect(ridgeLift(cliff, {}, warm(() => null))).toMatchObject({ reason: 'strong', compressed: true });
    expect(ridgeLift(cliff, {}, hour(19, 270, {}, z => z === 180 ? { temperatureC: 22 } : {}))).toMatchObject({ reason: null, compressed: true });
    expect(ridgeLift({ ...cliff, zc: 300 }, {}, hour(21, 270, {}, z => z === 180 ? { temperatureC: 22 } : {}))).toMatchObject({ compressed: false });
  });

  it('reads potential temperature from the model pressure, and a rise spread over levels', () => {
    // 1.7 K warmer 60 m up at constant pressure: an inversion only on the standard atmosphere.
    const flat = hour(21, 270, {}, z => ({ pressureHpa: 1000 - z / 1000, ...(z === 180 ? { temperatureC: 20 - 0.0065 * 120 + 1.7 } : {}) }));
    expect(ridgeLift(cliff, {}, flat)).toMatchObject({ reason: null, compressed: false });
    // 1.6 K then 1.1 K: neither step makes 2 K, the layer does.
    const steps = hour(21, 270, {}, z => z === 180 ? { temperatureC: 20 - 0.0065 * 120 + 1 } : z === 250 ? { temperatureC: 20 - 0.0065 * 120 + 4 } : {});
    expect(ridgeLift(cliff, {}, steps)).toMatchObject({ reason: 'strong', compressed: true });
  });

  it('reads a crest below the 10 m wind at the 10 m wind', () => {
    expect(ridgeLift({ ...cliff, zc: 40 }, {}, hour(18))).toMatchObject({ soarable: true });
  });

  it('uses the face the wind blows onto at a knife-edge', () => {
    expect(ridgeLift(knife, {}, hour(18, 90))).toMatchObject({ soarable: true, faceDeg: 90 });
    expect(ridgeLift(knife, {}, hour(18, 270))).toMatchObject({ soarable: true, faceDeg: 270 });
    expect(ridgeLift(knife, {}, hour(18, 0))).toMatchObject({ reason: 'dir' });
  });

  it('bridges isobaric levels from the 10 m wind without extrapolating', () => {
    // Lowest level 250 m above model terrain: the crest reads between 10 m (10 km/h) and 300 m (30 km/h).
    const isobaric: RidgeHour = { ...hour(30), wind10m: { mps: 10 / 3.6, fromDeg: 270 }, levels: hour(30).levels.slice(2).map(l => ({ ...l, heightM: l.heightM + 50 })) };
    expect(ridgeLift(cliff, {}, isobaric)!.onSlopeKmh).toBeCloseTo(10 + 20 * 40 / 240, 5);
    expect(ridgeLift(cliff, {}, { ...isobaric, levels: isobaric.levels.slice(0, 1) })).toBeNull();
    expect(ridgeLift({ ...cliff, zc: 40 }, {}, { ...isobaric, levels: [] })).toBeNull();
  });
});

describe('ridge rule and launch fit', () => {
  const at = (kmh: number, fromDeg: number) => ({ mps: kmh / 3.6, fromDeg });
  const sites = [{}, W_GOOD, { ...W_GOOD, windEstimated: true as const }, { wind: 0xaaaa }];
  const grid = [0, 5, 9, 12, 18, 22, 27, 30, 36].flatMap(kmh => [0, 90, 180, 250, 270, 290].map(from => at(kmh, from)));

  it('launch fit is off exactly where the shared predicate is, at sourced launches', () => {
    for (const site of sites.slice(1)) for (const ground of grid) for (const aloft of [null, ...grid]) for (const gust of [null, 25, 36]) {
      expect(launchFit(site, ground, aloft, gust) === FIT_OFF).toBe(launchOff(site, ground, aloft, gust));
    }
  });

  it('never soars where launch fit is off', () => {
    let soarable = 0;
    for (const site of sites) for (const ground of grid) for (const aloftKmh of [10, 20, 36]) for (const aloftFrom of [90, 270]) for (const gust of [null, 25, 36]) {
      const input = hour(ground.mps * 3.6, ground.fromDeg, { gustKmh: gust }, z => z >= 600 ? uv(aloftKmh, aloftFrom) : {});
      const verdict = ridgeLift(cliff, site, input)!, off = launchOff(site, ground, { mps: aloftKmh / 3.6, fromDeg: aloftFrom }, gust);
      if (off) expect(verdict.soarable).toBe(false);
      if (verdict.soarable) soarable++;
    }
    expect(soarable).toBeGreaterThan(0);
  });
});
