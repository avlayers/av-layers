import { expect, it } from 'vitest';
import { sampleWind, type WindField } from './glide-wind';

function field(): WindField {
  const east = Float32Array.from({ length: 27 }, (_, i) => i);
  return { size: 3, stepM: 100, levels: [10, 20, 100], east, north: east.map(v => 3 - v), maxWindMs: 35 };
}

it('blends signed components east, south and between uneven AGL levels', () => {
  const wind = field(), out = { eastMs: 0, northMs: 0 };
  expect(sampleWind(wind, 50, 25, 40, out)).toBe(true);
  expect(out).toEqual({ eastMs: 16.5, northMs: -13.5 });
  expect(sampleWind(wind, -100, -100, 0, out)).toBe(true);
  expect(out).toEqual({ eastMs: 0, northMs: 3 });
  expect(sampleWind(wind, 100, 100, 100, out)).toBe(true);
  expect(out).toEqual({ eastMs: 26, northMs: -23 });
});

it('requires only contributing neighbours, and leaves missing or out-of-field winds unknown', () => {
  const wind = field(), out = { eastMs: 0, northMs: 0 };
  wind.north[12] = NaN;
  wind.east[22] = NaN;
  expect(sampleWind(wind, 0, 0, 20, out)).toBe(true);
  expect(sampleWind(wind, -10, 0, 20, out)).toBe(false);
  expect(sampleWind(wind, 0, 0, 21, out)).toBe(false);
  expect(sampleWind(wind, 1, 0, 101, out)).toBe(false);
  expect(sampleWind(wind, 101, 0, 20, out)).toBe(false);
  expect(sampleWind(wind, 0, -101, 20, out)).toBe(false);
  expect(sampleWind(wind, 0, 0, -1, out)).toBe(false);
  expect(out).toEqual({ eastMs: 13, northMs: -10 });
});
