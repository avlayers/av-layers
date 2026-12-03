import { describe, expect, it } from 'vitest';
import { precipFieldFromRates } from './precip-field';
import { buildRainContourGeoJson } from './rain-contours';

const BOUNDS = { west: 10, south: 40, east: 12, north: 42 };

describe('buildRainContourGeoJson', () => {
  it.each([80, 224])('outlines a lone shower cell on a %i² field', size => {
    for (const [r, c, rate] of [[40, 40, 1], [41, 57, 1], [size - 63, size - 74, 5]] as const) {
      const rates = new Float32Array(size * size); rates[r * size + c] = rate;
      const shower = buildRainContourGeoJson(precipFieldFromRates(rates, size, size, BOUNDS)).features.filter(f => f.properties.tier === 'shower');
      expect(shower).toHaveLength(1);
    }
  });

  it('draws nothing for drizzle below the outline', () => {
    const rates = new Float32Array(80 * 80).fill(0.3);
    expect(buildRainContourGeoJson(precipFieldFromRates(rates, 80, 80, BOUNDS)).features).toEqual([]);
  });
});
