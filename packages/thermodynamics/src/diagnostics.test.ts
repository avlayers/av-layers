import { expect, it } from 'vitest';
import {
  boltonLclHeightMetersAgl, dewPointFromMixingRatioC, dewPointFromSpecificHumidityC,
  geometricWFromOmegaMps, mixingRatioFromDewPointKgKg, omegaFromGeometricWPaS
} from './index.js';

it('uses the Bolton condensation temperature with a saturated zero-height limit', () => {
  expect([boltonLclHeightMetersAgl(24, 12), boltonLclHeightMetersAgl(20, 20), boltonLclHeightMetersAgl(20, 21), boltonLclHeightMetersAgl(-274, -280)])
    .toEqual([expect.closeTo(1497.3572468263962, 8), 0, 0, NaN]);
});

it('round-trips moisture using the shared vapor-pressure constants', () => {
  const dewPoints = [-50, 0, 25], ratios = dewPoints.map(td => mixingRatioFromDewPointKgKg(td, 925));
  expect(ratios.map(r => [dewPointFromMixingRatioC(r, 925), dewPointFromSpecificHumidityC(r / (1 + r), 925)]))
    .toEqual(dewPoints.map(td => [expect.closeTo(td, 10), expect.closeTo(td, 10)]));
  expect([mixingRatioFromDewPointKgKg(25, 1), dewPointFromSpecificHumidityC(1, 1000), dewPointFromSpecificHumidityC(0, 1000)]).toEqual([NaN, NaN, NaN]);
});

it('converts omega with dry density and an upward-positive sign', () => {
  const density = 85000 / (287.05 * 283.15);
  expect([geometricWFromOmegaMps(-0.5, 850, 10), geometricWFromOmegaMps(0, 850, 10), geometricWFromOmegaMps(1, 0, 10), geometricWFromOmegaMps(1, 850, -273.15),
    omegaFromGeometricWPaS(0.5 / (density * 9.80665), 850, 10), geometricWFromOmegaMps(omegaFromGeometricWPaS(-2.5, 925, 22), 925, 22),
    omegaFromGeometricWPaS(0, 850, 10), omegaFromGeometricWPaS(1, 0, 10)])
    .toEqual([expect.closeTo(0.5 / (density * 9.80665), 12), 0, NaN, NaN, expect.closeTo(-0.5, 12), expect.closeTo(-2.5, 12), 0, NaN]);
});

it('uses virtual temperature in the hydrostatic pressure velocity estimate', () => {
  expect([omegaFromGeometricWPaS(0.4, 850, 27, 0.02), omegaFromGeometricWPaS(-0.4, 850, 27, 0.02), omegaFromGeometricWPaS(0.4, 850, 27, 1)])
    .toEqual([expect.closeTo(-3.8234635271193884, 10), expect.closeTo(3.8234635271193884, 10), NaN]);
});
