import { describe, expect, it } from 'vitest';
import { clampOpacity, previewRasterLayer } from './index';

describe('MapLibre raster layer', () => {
  it('applies default opacity exactly once on the raster layer', () => {
    const layer = previewRasterLayer();
    expect(layer.paint['raster-opacity']).toBe(0.5);
    expect(Object.keys(layer.paint).filter(key => key.includes('opacity'))).toEqual(['raster-opacity']);
  });

  it('clamps opacity', () => {
    expect(clampOpacity(2)).toBe(1);
    expect(clampOpacity(-1)).toBe(0);
    expect(clampOpacity(Number.NaN)).toBe(0.5);
  });
});
