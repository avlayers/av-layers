import { expect, it } from 'vitest';
import { sampleEchoMatches } from './point-products.js';

it('accepts a point echoed as itself or rounded to three decimals, half steps included', () => {
  for (const [lat, lon] of [[0.1235, 0.4995], [89.9995, 179.9995], [-45.0005, -179.9995], [46.123456789, 7.987654321]]) {
    const rounded = { lat: Math.sign(lat) * Math.round(Math.abs(lat) * 1000) / 1000, lon: Math.sign(lon) * Math.round(Math.abs(lon) * 1000) / 1000 };
    expect(sampleEchoMatches({ lat, lon }, { lat, lon })).toBe(true);
    expect(sampleEchoMatches(rounded, { lat, lon })).toBe(true);
  }
});

it('rejects an echo past half a step, truncated, or with longitude wrapped', () => {
  expect(sampleEchoMatches({ lat: 0.5006, lon: 0.5 }, { lat: 0.5, lon: 0.5 })).toBe(false);
  expect(sampleEchoMatches({ lat: 0.5, lon: 0.4994 }, { lat: 0.5, lon: 0.5 })).toBe(false);
  expect(sampleEchoMatches({ lat: 0.123, lon: 0 }, { lat: 0.1239, lon: 0 })).toBe(false);
  expect(sampleEchoMatches({ lat: 0, lon: -180 }, { lat: 0, lon: 179.9998 })).toBe(false);
});
