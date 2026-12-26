import { expect, it } from 'vitest';
import { fillQuantities } from './quantities.ts';
import { IMPERIAL, METRIC } from './units.ts';

const inBoth = (text: string): readonly string[] => [METRIC, IMPERIAL].map(units => fillQuantities(text, units));

it('writes the quantities of a text with two digits', () => {
  const text = '{height 50} to {height 1000}, {wind 4}, {climb 1.2}, {climb 0.35}, {distance 7500}';
  expect(inBoth(text)).toEqual([
    '50 m to 1,000 m, 14 km/h, 1.2 m/s, 0.35 m/s, 7.5 km',
    '160 ft to 3,300 ft, 8.9 mph, 240 ft/min, 69 ft/min, 4.7 mi'
  ]);
});
it('writes a difference in temperature without the zero of the scale', () => {
  expect(inBoth('{warmth 0.5}, {temperature 0} to {temperature -20}')).toEqual([
    '0.5 °C, 0 °C to −20 °C',
    '0.9 °F, 32 °F to −4 °F'
  ]);
});
