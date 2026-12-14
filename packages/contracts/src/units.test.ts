import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { LENSCHOW_F_MAX, SINK_RATE_MPS } from '@av/soaring/velocity';
import {
  climbBandForNet, DISPLAY_KNOTS_PER_MPS, displayedGustSpeed, inFeet, inUsUnits, parseUnitSystem, displayedWindSpeed, gustStandsOut, METRES_PER_FOOT, MPH_PER_MPS, peakNetClimbMps, quantizedBarbSpeed, shownClearanceM, thermalVelocityForNetClimb, updraftClimbBand
} from './units.ts';

it('rounds a shown clearance down to 50 m or 100 ft, keeping exact steps and zero', () => {
  expect([-210, -40, 0, 40, 140, 300].map(m => shownClearanceM(m, 'metric'))).toEqual([-250, -50, 0, 0, 100, 300]);
  const feet = (m: number) => Math.round(shownClearanceM(m, 'imperial') / METRES_PER_FOOT);
  expect([-210, -40, 0, 40, 140, 304.8, -304.8].map(feet)).toEqual([-700, -200, 0, 100, 400, 1000, -1000]);
  expect(shownClearanceM(140, 'knots')).toBe(shownClearanceM(140, 'imperial'));
});

it('reads knots as feet with metric weather and distance, and parses only the three choices', () => {
  expect((['metric', 'imperial', 'knots'] as const).map(system => [inFeet(system), inUsUnits(system)])).toEqual([[false, false], [true, true], [true, false]]);
  expect(['metric', 'imperial', 'knots', 'kt', '', null].map(parseUnitSystem)).toEqual(['metric', 'imperial', 'knots', null, null, null]);
});

it('reads the unit choice only through its predicates and tables', () => {
  // A ternary on one choice sends the third to the wrong branch; inFeet/inUsUnits or a Record<UnitSystem> say which.
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const sources = ['apps/preview/src', 'packages'].flatMap(dir => readdirSync(`${root}${dir}`, { recursive: true, encoding: 'utf8' })
    .filter(name => /\.tsx?$/.test(name) && !/\.test\.|node_modules|fixtures/.test(name)).map(name => `${dir}/${name}`))
    .filter(path => path !== 'packages/contracts/src/units.ts');
  const compare = /[!=]==\s*'(metric|imperial|knots)'|'(metric|imperial|knots)'\s*[!=]==/;
  expect(sources.length).toBeGreaterThan(100);
  expect(sources.filter(path => compare.test(readFileSync(`${root}${path}`, 'utf8')))).toEqual([]);
});

it.each([['metric', 3.6], ['imperial', MPH_PER_MPS], ['knots', DISPLAY_KNOTS_PER_MPS]] as const)('rounds winds and rounds gusts up in %s', (units, factor) => {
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
