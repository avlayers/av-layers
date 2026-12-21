import { expect, it } from 'vitest';
import { LENSCHOW_F_MAX, lenschowNormalizedUpdraft, SINK_RATE_MPS, usableLiftDepthM } from '@av/soaring/velocity';
import {
  cappedPeakNetClimbMps, climbBandForNet, displayedGustSpeed, displayedWindSpeed, formatPrecipitation, gustStandsOut, METRES_PER_FOOT, MPH_PER_MPS, peakNetClimbMps, quantizedBarbSpeed, shownClearanceM, thermalVelocityForNetClimb, updraftClimbBand
} from './units.ts';

it('distinguishes dry from a trace smaller than the displayed unit', () => {
  expect([0, 0.04, 0.1].map(mm => formatPrecipitation(mm, 'metric'))).toEqual(['0.0', '<0.1', '0.1']);
  expect([0, 0.125, 0.13].map(mm => formatPrecipitation(mm, 'imperial'))).toEqual(['0.00', '<0.01', '0.01']);
  expect(formatPrecipitation(0.04, 'metric-fpm')).toBe('<0.1');
  expect(formatPrecipitation(0.04, 'imperial-mps')).toBe('<0.01');
});

it('rounds a shown clearance down to 50 m or 100 ft, keeping exact steps and zero', () => {
  expect([-210, -40, 0, 40, 140, 300].map(m => shownClearanceM(m, 'metric'))).toEqual([-250, -50, 0, 0, 100, 300]);
  const feet = (m: number) => Math.round(shownClearanceM(m, 'imperial') / METRES_PER_FOOT);
  expect([-210, -40, 0, 40, 140, 304.8, -304.8].map(feet)).toEqual([-700, -200, 0, 100, 400, 1000, -1000]);
});

it.each([['metric', 3.6], ['imperial', MPH_PER_MPS]] as const)('rounds winds and rounds gusts up in %s', (units, factor) => {
  expect([0, 9.499 / factor, 9.501 / factor, 10 / factor].map(speed => displayedWindSpeed(speed, units))).toEqual([0, 9, 10, 10]);
  expect([0, 9.001 / factor, 10 / factor, 10.001 / factor].map(speed => displayedGustSpeed(speed, units))).toEqual([0, 10, 10, 11]);
});

it('quantizes WMO/ICAO knot speeds with a 2.5 kt calm threshold', () => {
  expect([0, 0.1, 0.4, 1, 2.49, 2.5, 5, 7.49, 7.5, 10, 12.49, 20, 50, NaN].map(knots => quantizedBarbSpeed(knots)))
    .toEqual([0, 0, 0, 0, 0, 5, 5, 5, 10, 10, 10, 20, 50, 0]);
});

it('rejects invalid speeds and conversion overflow', () => {
  for (const speed of [NaN, Infinity, -1, Number.MAX_VALUE]) {
    expect(displayedWindSpeed(speed, 'metric')).toBeNull();
    expect(displayedGustSpeed(speed, 'metric')).toBeNull();
  }
});

it('bands w* by the peak net climb the Windgram can draw from it', () => {
  expect(updraftClimbBand(1.5)?.label).toBe('Moderate');
  expect([updraftClimbBand(SINK_RATE_MPS / LENSCHOW_F_MAX), updraftClimbBand(null)]).toEqual([null, null]);
});

it('gives the peak net climb of w*, none at or below zero, and maps net climb back to w*', () => {
  expect(peakNetClimbMps(1)).toBeCloseTo(LENSCHOW_F_MAX - SINK_RATE_MPS, 9);
  expect(peakNetClimbMps(2)).toBeCloseTo(2 * 2.036 - 1.2, 2);
  expect([peakNetClimbMps(SINK_RATE_MPS / LENSCHOW_F_MAX), peakNetClimbMps(0.3), peakNetClimbMps(null), peakNetClimbMps(NaN)]).toEqual([null, null, null, null]);
  expect(peakNetClimbMps(thermalVelocityForNetClimb(2.5))).toBeCloseTo(2.5, 9);
  expect([climbBandForNet(0.84)?.label, climbBandForNet(2.5)?.label, climbBandForNet(0), climbBandForNet(null)]).toEqual(['Light', 'Good', null, null]);
});

it('calls a gust out 5 kt over the wind, 4 kt from yellow-tier gusts up', () => {
  expect([[10, 14], [10, 15], [13, 16.9], [13, 17.5], [10, null], [null, 20]].map(([wind, gust]) => gustStandsOut(wind ?? null, gust ?? null)))
    .toEqual([false, true, false, true, false, false]);
});

it('clips peak net climb to the accessible subcloud LCL envelope', () => {
  // w* giving +2.44 m/s unconstrained peak over a 2,400 m dry convective depth (peak at 750 m AGL).
  const wStar = thermalVelocityForNetClimb(2.44), groundM = 500, dryMslM = groundM + 2400;
  // Shallow marine/fog LCL at 3.83 m AGL yields negative net climb -> null.
  expect(cappedPeakNetClimbMps(wStar, dryMslM, 2400, groundM + 3.83)).toBeNull();
  // Cloud base at or below ground -> null.
  expect(cappedPeakNetClimbMps(wStar, dryMslM, 2400, groundM)).toBeNull();
  expect(cappedPeakNetClimbMps(wStar, dryMslM, 2400, groundM - 50)).toBeNull();
  // Intermediate 150 m AGL LCL clips climb to Lenschow(150/2400).
  expect(cappedPeakNetClimbMps(wStar, dryMslM, 2400, groundM + 150))
    .toBeCloseTo(wStar * lenschowNormalizedUpdraft(150 / 2400) - SINK_RATE_MPS, 9);
  // Deep 1,009 m AGL LCL (> 750 m peak) preserves the full +2.44 m/s peak.
  expect(cappedPeakNetClimbMps(wStar, dryMslM, 2400, groundM + 1009)).toBeCloseTo(2.44, 9);
  // No cloud base (blue sky) preserves the full peak.
  expect(cappedPeakNetClimbMps(wStar, dryMslM, 2400, null)).toBeCloseTo(2.44, 9);
  // Weak thermal (unitCrit < 1) reconstructs dry convective depth before computing zetaMax.
  const weakW = 1.0, unitCrit = usableLiftDepthM(1, weakW)!, dryAglM = 2400 * unitCrit;
  expect(cappedPeakNetClimbMps(weakW, groundM + dryAglM, dryAglM, groundM + 150))
    .toBeCloseTo(weakW * lenschowNormalizedUpdraft(150 / 2400) - SINK_RATE_MPS, 9);
  // Incomplete ground datum falls back to unconstrained dry peak; zero/negative liftAglM returns null.
  expect(cappedPeakNetClimbMps(wStar, dryMslM, null, groundM + 3.83)).toBeCloseTo(2.44, 9);
  expect(cappedPeakNetClimbMps(wStar, dryMslM, 0, null)).toBeNull();
});
