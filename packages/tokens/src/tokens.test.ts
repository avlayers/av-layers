import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { tokensCss } from './css.ts';
import { icons } from './icons.ts';
import { colorAt, scales, type Scale } from './scales.ts';
import { dark, light, type ColorName } from './tokens.ts';

const channel = (byte: number) => {
  const value = byte / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) =>
  [1, 3, 5].reduce(
    (sum, at, i) => sum + channel(parseInt(hex.slice(at, at + 2), 16)) * [0.2126, 0.7152, 0.0722][i]!,
    0
  );
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

it('writes the stylesheet that is checked in', () => {
  expect(readFileSync(new URL('../tokens.css', import.meta.url), 'utf8')).toBe(tokensCss());
});

it('keeps text readable on every surface it lies on, in both looks', () => {
  const pairs: [ColorName, ColorName][] = [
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
    ['plan-text', 'paper'],
    ['plan-text', 'plan-tint'],
    ['on-strong', 'ok'],
    ['on-strong', 'no'],
    ['on-strong', 'plan']
  ];
  const weak = [light, dark].flatMap(look =>
    pairs
      .filter(([text, ground]) => contrast(look[text], look[ground]) < 4.5)
      .map(([text, ground]) => `${text} on ${ground}: ${contrast(look[text], look[ground]).toFixed(2)}`)
  );
  expect(weak).toEqual([]);
});

it('gives every step of a scale one colour, and lift darkens all the way', () => {
  for (const [name, scale] of Object.entries(scales) as [string, Scale][]) {
    expect(scale.colors, name).toHaveLength(scale.steps.length);
    expect(
      [...scale.steps].sort((a, b) => a - b),
      name
    ).toEqual(scale.steps);
  }
  const lift = scales.climb.colors.map(luminance);
  expect([...lift].sort((a, b) => b - a)).toEqual(lift);
  expect(colorAt(scales.climb, 0.4)).toBeNull();
  expect(colorAt(scales.climb, 2)).toBe(scales.climb.colors[2]);
  expect(colorAt(scales.climb, 99)).toBe(scales.climb.colors.at(-1));
});

it('draws icons without a colour of their own', () => {
  for (const [name, body] of Object.entries(icons))
    expect(body.replaceAll('currentColor', ''), name).not.toMatch(/#[0-9a-f]{3}|rgb|stroke="(?!none)/i);
});
