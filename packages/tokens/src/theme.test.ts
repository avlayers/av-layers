import { readFileSync } from 'node:fs';
import { LIFT_COLORS } from '@av/contracts/lift-palette';
import { expect, it } from 'vitest';
import { rgb } from './color.ts';
import { tokensCss } from './css.ts';
import { icons } from './icons.ts';
import { paneIcons } from './pane-icons.ts';
import { land, landNames, landUnderLayer } from './land.ts';
import { scales, type Scale } from './scales.ts';
import { dark, light, type ColorName } from './theme.ts';

const channel = (byte: number): number => {
  const value = byte / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string): number =>
  rgb(hex).reduce((sum, byte, i) => sum + channel(byte) * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

it('matches tokens.css', () => {
  expect(readFileSync(new URL('../tokens.css', import.meta.url), 'utf8')).toBe(tokensCss());
});
it('has a contrast of at least 4.5 for text on its surfaces, in both looks', () => {
  const pairs: [text: ColorName, surface: ColorName][] = [
    ['ink', 'paper'],
    ['ink', 'tile'],
    ['ink', 'raised'],
    ['ink-soft', 'paper'],
    ['ink-soft', 'tile'],
    ['ok-text', 'paper'],
    ['care-text', 'paper'],
    ['no-text', 'paper'],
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
    ['lift-text-5', 'paper'],
    ['lift-text-6', 'paper'],
    ['rain-text', 'paper'],
    ['on-lift-1', 'lift-chip-1'],
    ['on-lift-2', 'lift-chip-2'],
    ['on-lift-3', 'lift-chip-3'],
    ['on-lift-4', 'lift-chip-4'],
    ['on-lift-5', 'lift-chip-5'],
    ['on-lift-6', 'lift-chip-6']
  ];
  const weak = Object.entries({ light, dark }).flatMap(([name, look]) =>
    pairs
      .map(([text, surface]) => ({ text, surface, value: contrast(look[text], look[surface]) }))
      .filter(({ value }) => value < 4.5)
      .map(({ text, surface, value }) => `${name}: ${text} on ${surface} ${value.toFixed(2)}`)
  );
  expect(weak).toEqual([]);
});
it('has a contrast of at least 3 for lines on paper and on the sky, in both looks', () => {
  const lines: ColorName[] = [
    ...(['ok-text', 'care-line', 'no-text', 'plan-text', 'airspace-line', 'notam-line'] as const),
    ...(['inversion', 'wave', 'front', 'breeze'] as const)
  ];
  const weak = Object.entries({ light, dark }).flatMap(([name, look]) =>
    lines.flatMap(line =>
      (['paper', 'sky-top', 'sky-low'] as const)
        .map(ground => ({ ground, value: contrast(look[line], look[ground]) }))
        .filter(({ value }) => value < 3)
        .map(({ ground, value }) => `${name}: ${line} on ${ground} ${value.toFixed(2)}`)
    )
  );
  expect(weak).toEqual([]);
});
it('has one colour per step of a scale, and warm colours of decreasing luminance', () => {
  for (const [name, { steps, colors }] of Object.entries(scales) as [string, Scale][]) {
    expect(colors, name).toHaveLength(steps.length);
    expect(
      [...steps].sort((a, b) => a - b),
      name
    ).toEqual(steps);
  }
  for (const { colors } of [scales.topMetres, scales.stars, scales.ridge]) {
    const warm = colors.map(luminance);
    expect([...warm].sort((a, b) => b - a)).toEqual(warm);
  }
});
it('has no colours in icons', () => {
  for (const [name, body] of Object.entries({ ...icons, ...paneIcons }))
    expect(body.replaceAll('currentColor', ''), name).not.toMatch(/#[0-9a-f]{3}|rgb|stroke="(?!none)/i);
});
it('knows of every style of the land whether it is dark', () => {
  const seen = landNames.map(name => [name, luminance(land[name].heights[1]![1]) < 0.2]);
  expect(landNames.map(name => [name, land[name].isDark])).toEqual(seen);
});
it('keeps the canvas styles of a style under a layer', () => {
  for (const name of landNames) expect(landUnderLayer[name].ink, name).toBe(land[name].ink);
});
it('shows the classic style with colours of its palette', () => {
  for (const color of land.classic.swatch.match(/#\w+/g)!) expect(LIFT_COLORS).toContain(color);
});
