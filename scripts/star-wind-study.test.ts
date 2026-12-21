import { expect, it } from 'vitest';
import { cellMask, latlon } from '~tests/science-fixtures.js';
import { normalizedFixtureFrame } from './fixtures/normalized-provider.js';
import { deriveNativeColumnDiagnostics, STAR_CHECK_WIND_ALOFT } from '@av/soaring';
import { starInput } from '../packages/forecast/src/native-fields.js';
import { studyWindFrame, trialWind } from './star-wind-study.js';

const model = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };

function setup(hour = 12) {
  const grid = latlon({ width: 3, height: 3, lat0: 0.1, dx: 0.1, dy: -0.1 });
  const frame = normalizedFixtureFrame(grid, Uint32Array.from({ length: 9 }, (_, index) => index), '2026-06-21T00:00:00Z', hour, 1);
  const array = (n: number) => new Float32Array(9).fill(n);
  const field = (n: number) => ({ values: array(n), missing: new Uint8Array(9) });
  const reference = { ridgeM: array(100), floorM: array(100) };
  const wind = [3, 3, 3].map(field), gust = field(4);
  frame.precipitationMmPerHour!.fill(0);
  frame.auxSurface = { u10mMps: field(2), v10mMps: field(0), gust10mMps: gust, pblHeightM: field(800), capeJkg: field(0) };
  frame.auxLevels = { rhPercent: [50, 50, 50].map(field), uWindMps: wind, vWindMps: [0, 0, 0].map(field) };
  const run = () => Object.fromEntries(studyWindFrame(frame, cellMask(grid, i => i === 4 ? 1 : 2), model, reference).map(r => [r.trial, r]));
  const noLift = () => { frame.sensibleHeatFluxWm2[4] = -20; frame.latentHeatFluxWm2[4] = 0; frame.temp2mK[4] = 285; };
  return { run, frame, wind, gust, noLift, reference };
}

it('keeps the 49.1 km/h case unblocked in v19 (blocked under v18 limits) and leaves >= 50 km/h gusts, rain, gaps and night blocked', () => {
  const { run, gust, wind, noLift, frame } = setup();
  gust.values[4] = 49.1 / 3.6;
  expect(run().v19.blocked).toEqual({});
  expect(run().v18Limits).toMatchObject({ blocked: { gusts: 1 }, gained: 1 });
  noLift();
  expect(run().v19.blocked).toEqual({});
  expect(run().v18Limits).toMatchObject({ blocked: { gusts: 1 }, gained: 1 });
  gust.values[4] = 52 / 3.6;
  expect(run().v19.blocked).toEqual({ gusts: 1 });
  expect(run().gust55).toMatchObject({ lost: 1, maxStars: 0, noLift: 1 });
  frame.precipitationMmPerHour![4] = 1;
  expect(run().C.blocked).toEqual({ rain: 1 });
  frame.precipitationMmPerHour![4] = 0;
  wind[0].missing[4] = 1;
  expect(run().C.blocked).toEqual({ gusts: 1 });
  const night = setup(3);
  night.gust.values[4] = 52 / 3.6;
  expect(night.run().C.blocked).toEqual({ gusts: 1 });
});

it('replays the native neighbourhood, keeping a no-lift column at zero and preserving the exposed ridge', () => {
  const { run, frame, wind, noLift, reference } = setup();
  const baseTemp2mK = frame.temp2mK[4]!;
  wind[1].values.fill(16);
  wind[2].values.fill(16);
  noLift();
  // v19 does not propagate wind-aloft from neighbours into calm no-lift columns.
  expect(run().v19.blocked).toEqual({});
  reference.ridgeM[4] = 550;
  expect(run().v19.blocked).toEqual({});
  // An exposed ridge without a capping inversion reaching into the 16 m/s layer stays blocked.
  frame.temp2mK[4] = baseTemp2mK;
  reference.ridgeM[4] = 1100;
  expect(run().v19.blocked).toEqual({ 'wind-aloft': 1 });
});

it('separates low-wind, 10 m surface gale and paired-column triggers and keeps simultaneous causes', () => {
  const { run, gust, wind, reference, frame } = setup();
  frame.hgtM[0]![4] = 400;
  reference.ridgeM[4] = 500;
  frame.auxSurface!.u10mMps!.values[4] = 8;
  wind[0].values[4] = 52 / 3.6;
  const mountain = run();
  expect(mountain.v19.blocked).toEqual({ 'wind-low': 1 });
  expect(mountain.low55).toMatchObject({ lost: 1, maxStars: 0.5 });
  // 10 m surface gale (>= 38 km/h) blocks even when low55 raises the band threshold.
  frame.auxSurface!.u10mMps!.values[4] = 10.6;
  wind[0].values[4] = 10.6;
  expect(run().low55.blocked).toEqual({ 'wind-low': 1 });
  // Paired 45/45 km/h column gale blocks in v19 and clears in noPair unless gust >= 50 km/h also blocks.
  reference.ridgeM[4] = 100;
  frame.auxSurface!.u10mMps!.values[4] = 8;
  wind[0].values[4] = 46 / 3.6;
  wind[1].values[4] = 46 / 3.6;
  expect(run().v19.blocked).toEqual({ 'wind-aloft': 1 });
  expect(run().noPair).toMatchObject({ lost: 1, maxStars: 0.5 });
  gust.values[4] = 14;
  expect(run().noPair.blocked).toEqual({ gusts: 1 });
});

it('bounds near-terrain wind and excludes the 1000 m crest at 44.75° S, 169.75° E on 22 Dec 2026 00 UTC', () => {
  // WRF-NZ f012, published vectors bracketing 500 m, TOL, ridge + 500 m and 1,000 m.
  const levels = [
    [1880, 7.07, 3.25], [1973, 7.83, 4.57], [2073, 8.69, 6.06],
    [2183, 9.6, 7.59], [2301, 10.46, 9.14], [2430, 11.15, 10.75]
  ].map(([heightM, uMps, vMps]) => ({ heightM: heightM!, uMps: uMps!, vMps: vMps!, temperatureC: NaN }));
  const native = { terrainM: 1391, surfaceTemperatureC: NaN, wind10mU: 3.666, wind10mV: -1.015, levels };
  const diagnostic = { ...deriveNativeColumnDiagnostics(native), thermalTopM: 1955.7466, thermalVelocityMps: 1.57382, effectiveCloudLimitM: 2562.85 };
  const read = () => starInput({}, 0, native, levels.length, diagnostic, { ridgeM: 1611, reliefM: 871 }, true);
  const v19 = trialWind('v19', model, true, read);
  expect(v19.candidate.nearWindMps! * 3.6).toBeCloseTo(31.76);
  expect(v19.candidate.crestWindMps).toBe(0);
  expect(v19.column.checks & STAR_CHECK_WIND_ALOFT).toBe(0);
});
