import { describe, expect, it } from 'vitest';
import { mercY } from '../map/mercator';
import { precipFieldFromRates, samplePrecipMmh, SHOWER_FLOOR_MMH } from './precip-field';

const BOUNDS = { west: 10, south: 40, east: 12, north: 42 };

const RATE = 3.5;
const uniform = (cols: number, rows: number, rate = RATE) => precipFieldFromRates(new Float32Array(cols * rows).fill(rate), cols, rows, BOUNDS);

describe('precipFieldFromRates', () => {
  it('keeps a lone shower cell showery through the smoothing without hardening heavier edges', () => {
    const rates = new Float32Array(9 * 9); rates[4 * 9 + 4] = 3;
    const field = precipFieldFromRates(rates, 9, 9, BOUNDS);
    expect(field.mmh[4 * 9 + 4]).toBeCloseTo(SHOWER_FLOOR_MMH, 6);
    expect(field.mmh[4 * 9 + 5]).toBeGreaterThan(0);
    // A wide block's edge cell keeps its smoothed, softer rate.
    const block = new Float32Array(9 * 9); for (let i = 0; i < 81; i++) if (i % 9 >= 4) block[i] = 4;
    expect(precipFieldFromRates(block, 9, 9, BOUNDS).mmh[4 * 9 + 4]).toBeLessThan(4);
  });

  it('keeps a uniform rate with a normalised wet CDF over Mercator bounds', () => {
    const field = precipFieldFromRates(new Float32Array(256).fill(RATE), 16, 16, BOUNDS, 'k');
    expect(field.key).toBe('k');
    expect([field.cols, field.rows]).toEqual([16, 16]);
    expect(field.maxMmh).toBeCloseTo(RATE, 5);
    expect(field.wetFraction).toBe(1);
    expect(field.wetIndices.length).toBe(256);
    expect(field.wetCdf[255]).toBe(1);
    for (let i = 1; i < 256; i++) expect(field.wetCdf[i]!).toBeGreaterThanOrEqual(field.wetCdf[i - 1]!);
    expect(field.yNorth).toBeCloseTo(mercY(42), 12);
    expect(field.ySouth).toBeCloseTo(mercY(40), 12);
  });

  it('reads a dry field as dry', () => {
    const field = uniform(8, 8, 0);
    expect(field.maxMmh).toBe(0);
    expect(field.wetIndices.length).toBe(0);
    expect(field.wetFraction).toBe(0);
  });

  it('smooths a single wet cell into its neighbours', () => {
    const rates = new Float32Array(81);
    rates[4 * 9 + 4] = 35;
    const field = precipFieldFromRates(rates, 9, 9, BOUNDS);
    const centre = field.mmh[4 * 9 + 4]!;
    expect(centre).toBeGreaterThan(field.mmh[4 * 9 + 5]!);
    expect(field.mmh[4 * 9 + 5]!).toBeGreaterThan(0);
    expect(field.mmh[0]).toBe(0);
  });
});

describe('samplePrecipMmh', () => {
  const field = uniform(16, 16);

  it('returns the field rate inside the bounds, wrapping longitude', () => {
    expect(samplePrecipMmh(field, 11, 41)).toBeCloseTo(RATE, 5);
    expect(samplePrecipMmh(field, 11 + 360, 41)).toBeCloseTo(RATE, 5);
  });

  it('returns 0 outside the bounds', () => {
    expect(samplePrecipMmh(field, 11, 43)).toBe(0);
    expect(samplePrecipMmh(field, 13, 41)).toBe(0);
  });
});
