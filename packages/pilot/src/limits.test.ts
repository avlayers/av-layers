import { expect, it } from 'vitest';
import {
  DEFAULT_LIMITS,
  DEFAULT_WING,
  isWithin,
  LIMIT_COLOURS,
  LIMIT_IDS,
  LIMIT_RANGES,
  WING_RANGES,
  type ValueRange
} from './limits.ts';

/** Names of the values outside of their range. */
const outside = (values: object, ranges: Readonly<Record<string, ValueRange>>): readonly string[] =>
  Object.entries(values).flatMap(([name, value]) => (isWithin(value, ranges[name]!) ? [] : [name]));

it('the default limits and the default wing are within the ranges of the settings', () => {
  expect([...outside(DEFAULT_LIMITS, LIMIT_RANGES), ...outside(DEFAULT_WING, WING_RANGES)]).toEqual([]);
});
it.each(LIMIT_IDS)('the colours of %s are in order, and its default is before amber', id => {
  const [green, amber, red] = LIMIT_COLOURS[id];
  /* a lower cloud base is the harder limit */
  const way = id === 'gap' ? -1 : 1;
  expect([green, amber, red].every(value => isWithin(value, LIMIT_RANGES[id]))).toBe(true);
  expect(green * way).toBeLessThan(DEFAULT_LIMITS[id] * way);
  expect(DEFAULT_LIMITS[id] * way).toBeLessThan(amber * way);
  expect(amber * way).toBeLessThan(red * way);
});
