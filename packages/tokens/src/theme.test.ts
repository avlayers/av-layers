import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { tokensCss } from './css.ts';
import { icons } from './icons.ts';
import { liftStep, scales, stepOf, type Scale } from './scales.ts';
import { dark, light, type ColorName } from './theme.ts';

const channel = (byte: number): number => {
  const value = byte / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string): number =>
  [1, 3, 5].reduce(
    (sum, at, i) => sum + channel(parseInt(hex.slice(at, at + 2), 16)) * [0.2126, 0.7152, 0.0722][i]!,
    0
  );
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

it('matches the stylesheet that is checked in', () => {
  expect(readFileSync(new URL('../tokens.css', import.meta.url), 'utf8')).toBe(tokensCss());
});
it('keeps text at a contrast of 4.5 or more on its surfaces, in both looks', () => {
  const pairs: [text: ColorName, surface: ColorName][] = [
    ['ink', 'paper'],
    ['ink', 'tile'],
    ['ink-soft', 'paper'],
    ['ink-soft', 'tile'],
    ['ok-text', 'paper'],
    ['ok-text', 'ok-tint'],
    ['care-text', 'paper'],
    ['care-text', 'care-tint'],
    ['no-text', 'paper'],
    ['no-text', 'no-tint'],
    ['on-strong', 'ok'],
    ['on-strong', 'no'],
    ['on-strong', 'plan'],
    ['on-strong', 'airspace'],
    ['plan-text', 'paper'],
    ['outline', 'care'],
    ['on-time', 'time'],
    ['on-strong', 'strap'],
    ['strap-care', 'strap'],
    ['strap-no', 'strap'],
    ['lift-text-1', 'paper'],
    ['lift-text-2', 'paper'],
    ['lift-text-3', 'paper'],
    ['lift-text-4', 'paper'],
    ['lift-text-5', 'paper']
  ];
  const weak = Object.entries({ light, dark }).flatMap(([name, look]) =>
    pairs
      .map(([text, surface]) => ({ text, surface, value: contrast(look[text], look[surface]) }))
      .filter(({ value }) => value < 4.5)
      .map(({ text, surface, value }) => `${name}: ${text} on ${surface} ${value.toFixed(2)}`)
  );
  expect(weak).toEqual([]);
});
it('gives every step of a scale one colour, and lift darkens all the way', () => {
  for (const [name, { steps, colors }] of Object.entries(scales) as [string, Scale][]) {
    expect(colors, name).toHaveLength(steps.length);
    expect(
      [...steps].sort((a, b) => a - b),
      name
    ).toEqual(steps);
  }
  const lift = scales.climb.colors.map(luminance);
  expect([...lift].sort((a, b) => b - a)).toEqual(lift);
});
it('counts steps from the first threshold, and weak lift as step 1', () => {
  expect([0.4, 0.5, 2, 99].map(climb => stepOf(scales.climb, climb))).toEqual([0, 1, 3, 5]);
  expect([0.1, 2.9].map(liftStep)).toEqual(['1', '4']);
});
it('draws icons without colours of their own', () => {
  for (const [name, body] of Object.entries(icons))
    expect(body.replaceAll('currentColor', ''), name).not.toMatch(/#[0-9a-f]{3}|rgb|stroke="(?!none)/i);
});
