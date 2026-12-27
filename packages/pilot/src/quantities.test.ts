import { expect, it } from 'vitest';
import { fillQuantities } from './quantities.ts';
import { IMPERIAL, METRIC } from './units.ts';

const inBoth = (text: string): readonly string[] => [METRIC, IMPERIAL].map(units => fillQuantities(text, units));

it('writes the quantities of a text as round numbers', () => {
  const text = '{height 10}, {height 50} to {height 300}, {height 500}, {wind 4}, {climb 1.2}, {climb 0.35}';
  expect(inBoth(text)).toEqual([
    '10 m, 50 m to 300 m, 500 m, 14 km/h, 1.2 m/s, 0.35 m/s',
    '33 ft, 150 ft to 1000 ft, 1600 ft, 9 mph, 240 ft/min, 70 ft/min'
  ]);
  expect(inBoth('{distance 1500}, {distance 7500}')).toEqual(['1.5 km, 7.5 km', '0.9 mi, 5 mi']);
});
it('writes a difference in temperature without the zero of the scale', () => {
  expect(inBoth('{warmth 0.5}, {temperature 0} to {temperature -20}')).toEqual([
    '0.5 °C, 0 °C to −20 °C',
    '0.9 °F, 32 °F to −4 °F'
  ]);
});
