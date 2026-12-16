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

describe('precipFieldFromRates with unknown cells', () => {
  const bounds = { west: 0, south: 0, east: 1, north: 1 };
  it('does not dilute a wet edge with cells outside the grid, and marks missing cells invalid', () => {
    // One row: known rain 0, 2, 2, 2 then unknown past the model's edge.
    const known = precipFieldFromRates(new Float32Array([0, 2, 2, 2, 0, 0]), 6, 1, bounds);
    const edge = precipFieldFromRates(new Float32Array([0, 2, 2, 2, NaN, NaN]), 6, 1, bounds);
    expect(edge.mmh[3]!).toBeGreaterThan(known.mmh[3]!);
    expect(edge.mmh[3]!).toBeCloseTo(2, 5);
    expect([edge.mmh[4], edge.mmh[5]]).toEqual([0, 0]);
    expect(Array.from(edge.valid)).toEqual([1, 1, 1, 1, 0, 0]);
    expect(edge.hasInvalid).toBe(true);
    expect(known.hasInvalid).toBe(false);
    expect(Array.from(edge.mmh).every(Number.isFinite)).toBe(true);
  });

  it('keeps an invalid stripe distinct from dry 0 mm/h in samplePrecipMmh and never interpolates across it', () => {
    // 5x1 row: [wet 4, wet 4, invalid, dry 0, dry 0] over lon [0, 4]
    const striped = precipFieldFromRates(new Float32Array([4, 4, NaN, 0, 0]), 5, 1, { west: 0, south: 0, east: 4, north: 1 });
    expect(Array.from(striped.valid)).toEqual([1, 1, 0, 1, 1]);
    expect(striped.mmh[1]!).toBeCloseTo(4, 5);
    expect(striped.mmh[3]).toBe(0);
    // Wet side stays 4, invalid stripe returns null (not 0), dry side returns 0.
    expect(samplePrecipMmh(striped, 1, 0.5)).toBeCloseTo(4, 5);
    expect(samplePrecipMmh(striped, 1.4, 0.5)).toBeCloseTo(4, 5);
    expect(samplePrecipMmh(striped, 2, 0.5)).toBeNull();
    expect(samplePrecipMmh(striped, 2.4, 0.5)).toBeNull();
    expect(samplePrecipMmh(striped, 2.6, 0.5)).toBe(0);
    expect(samplePrecipMmh(striped, 3, 0.5)).toBe(0);

    // An otherwise dry field with missing cells still returns null on missing cells and 0 on dry cells.
    const dryWithHole = precipFieldFromRates(new Float32Array([0, NaN, 0]), 3, 1, { west: 0, south: 0, east: 2, north: 1 });
    expect(samplePrecipMmh(dryWithHole, 0, 0.5)).toBe(0);
    expect(samplePrecipMmh(dryWithHole, 1, 0.5)).toBeNull();
    expect(samplePrecipMmh(dryWithHole, 2, 0.5)).toBe(0);
  });

  it('leaves a field without unknown cells exactly as before', () => {
    const rates = Float32Array.from({ length: 64 }, (_, i) => (i * 37 % 11) / 3);
    const a = precipFieldFromRates(rates, 8, 8, bounds).mmh;
    // The old kernel, inline.
    const tmp = new Float32Array(64), mmh = new Float32Array(64);
    let src = rates;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < 64; i++) { const c = i % 8; tmp[i] = (src[c > 0 ? i - 1 : i]! + 2 * src[i]! + src[c < 7 ? i + 1 : i]!) * 0.25; }
      for (let i = 0; i < 64; i++) { const r = Math.floor(i / 8); mmh[i] = (tmp[r > 0 ? i - 8 : i]! + 2 * tmp[i]! + tmp[r < 7 ? i + 8 : i]!) * 0.25; }
      src = mmh;
    }
    for (let i = 0; i < 64; i++) mmh[i] = Math.max(mmh[i]!, Math.min(rates[i]!, SHOWER_FLOOR_MMH));
    expect(Array.from(a)).toEqual(Array.from(mmh));
  });
});
