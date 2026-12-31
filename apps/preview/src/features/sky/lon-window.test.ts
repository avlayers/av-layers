import { describe, expect, it } from 'vitest';
import { alignedTo, lonWindow } from './lon-window';
import { MAX_LAT } from '../map/mercator';
import { scaleAdaptiveSampleBox, synopticFieldCoversView } from './synoptic-sampler';

describe('lonWindow', () => {
  it.each([
    [170, 190, -190, -170],
    [181, 191, -179, -169],
    [-191, -181, 169, 179],
    [530, 540, 170, 180],
    [-20, 10, -20, 10]
  ])('keeps %s..%s as one span with its centre inside ±180 (%s..%s)', (west, east, w, e) => {
    const window = lonWindow(west, 10, east, 20);
    expect(window.west).toBeCloseTo(w);
    expect(window.east).toBeCloseTo(e);
  });

  it('treats a world-spanning view as the whole world and clamps latitude', () => {
    expect(lonWindow(-400, -89, 400, 89)).toEqual({ west: -180, south: -MAX_LAT, east: 180, north: MAX_LAT });
  });

  it('pads across the seam without clamping at 180°', () => {
    const box = scaleAdaptiveSampleBox(lonWindow(175, 0, 185, 10), false);
    expect(box.east - box.west).toBeGreaterThan(10);
    expect((box.west + box.east) / 2).toBeCloseTo(-180);
  });

  it('gives equivalent ±360° views the same cache key', () => {
    const a = scaleAdaptiveSampleBox(lonWindow(10, 40, 20, 50), false);
    const b = scaleAdaptiveSampleBox(lonWindow(370, 40, 380, 50), false);
    const c = scaleAdaptiveSampleBox(lonWindow(-350, 40, -340, 50), false);
    expect(b.key).toBe(a.key);
    expect(c.key).toBe(a.key);
  });

  it('snaps the box outward so views sharing a key share a covering box', () => {
    const a = scaleAdaptiveSampleBox(lonWindow(10.01, 40.02, 20.03, 50.01), false);
    const b = scaleAdaptiveSampleBox(lonWindow(10.05, 40.05, 20.05, 50.05), false);
    expect(b.key).toBe(a.key);
    expect(b).toEqual(a);
    for (const view of [lonWindow(10.01, 40.02, 20.03, 50.01), lonWindow(10.05, 40.05, 20.05, 50.05)]) expect(synopticFieldCoversView(a, view)).toBe(true);
    for (const edge of [a.west, a.south, a.east, a.north]) expect(Number.isInteger(edge * 2)).toBe(true);
    const world = scaleAdaptiveSampleBox(lonWindow(-180, -85, 180, 85), false);
    expect([world.west, world.east]).toEqual([-180, 180]);
    expect(Math.abs(world.north)).toBeLessThanOrEqual(MAX_LAT);
    const tiny = scaleAdaptiveSampleBox(lonWindow(44.42, 40.12, 44.46, 40.15), false);
    expect(Number.isInteger(tiny.west * 128)).toBe(true);
    expect(tiny.east - tiny.west).toBeLessThan(0.2);
  });

  it('keeps the snapped centre inside [-180, 180) near the antimeridian', () => {
    expect(scaleAdaptiveSampleBox(lonWindow(170.1, 40, 189.7, 50), true)).toMatchObject({ west: -198, east: -162, cols: 11, rows: 7 });
    for (let centre = 179; centre <= 181; centre += 0.0137) for (const span of [0.05, 0.4, 3, 19.6, 60]) for (const pressure of [false, true]) {
      const box = scaleAdaptiveSampleBox(lonWindow(centre - span / 2, 10, centre + span / 2, 10 + span / 2), pressure), middle = (box.west + box.east) / 2;
      expect(middle).toBeGreaterThanOrEqual(-180);
      expect(middle).toBeLessThan(180);
    }
  });

  it('finds a cached field across the seam from either side', () => {
    const field = scaleAdaptiveSampleBox(lonWindow(172, 0, 188, 10), false);
    expect(synopticFieldCoversView(field, lonWindow(174, 2, 186, 8))).toBe(true);
    expect(synopticFieldCoversView(field, lonWindow(-186, 2, -174, 8))).toBe(true);
    expect(synopticFieldCoversView(field, lonWindow(10, 2, 22, 8))).toBe(false);
  });

  it('aligns a view to a reference by whole turns only', () => {
    expect(alignedTo({ west: -179, south: 0, east: -170, north: 1 }, { west: 170, south: 0, east: 200, north: 1 }).west).toBe(181);
  });
});
