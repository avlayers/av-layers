import { expect, it } from 'vitest';
import { isWithin, LIMIT_RANGES, PILOTS, WING_RANGES, WINGS, type ValueRange } from './limits.ts';

/** Names of the values outside of their range. */
const outside = (
  values: Readonly<Record<string, number>>,
  ranges: Readonly<Record<string, ValueRange>>
): readonly string[] => Object.keys(ranges).filter(name => !isWithin(values[name]!, ranges[name]!));

it('all pilot types and wings are within the ranges of the settings', () => {
  expect(Object.values(PILOTS).flatMap(limits => outside(limits, LIMIT_RANGES))).toEqual([]);
  expect(Object.values(WINGS).flatMap(wing => outside(wing, WING_RANGES))).toEqual([]);
});
