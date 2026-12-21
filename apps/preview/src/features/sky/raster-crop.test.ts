import { describe, expect, it } from 'vitest';
import { canonicalTileX, planRasterCrop } from './raster-crop';

const ARMENIA: [number, number, number, number] = [44.27798057856188, 40.104612670852696, 44.72201942143812, 40.29538732914732];

describe('native raster crop', () => {
  it('matches the Armenia native-z10 fixture including margin and gutter', () => {
    const crop = planRasterCrop(ARMENIA, 10)!;
    expect(crop.visiblePixelSize).toEqual([324, 183]);
    expect([crop.retainedPixelSize[0] - 2, crop.retainedPixelSize[1] - 2]).toEqual([389, 219]);
    expect(crop.retainedPixelSize).toEqual([391, 221]);
    expect(crop.bytes).toBe(391 * 221 * 4);
    expect(crop.bytes * 48 / (1024 * 1024)).toBeCloseTo(15.8223, 4);
    expect(crop.tiles.length).toBeGreaterThan(0);
    expect(crop.tiles.every(tile => tile.drawX > -256 && tile.drawX < crop.width && tile.drawY > -256 && tile.drawY < crop.height)).toBe(true);
    expect(crop.tiles.every(tile => tile.canonicalX >= 0 && tile.canonicalX < 2 ** crop.zoom)).toBe(true);
  });

  it('keeps canonical URLs and coherent coordinates across the dateline', () => {
    const crop = planRasterCrop([170, -20, -170, 20], 3)!;
    expect(crop.tiles.every(tile => tile.canonicalX >= 0 && tile.canonicalX < 8)).toBe(true);
    expect(crop.tiles.some(tile => tile.x < 0 || tile.x >= 8)).toBe(true);
    const west = crop.coordinates[0][0], east = crop.coordinates[1][0];
    expect(east - west).toBeGreaterThan(0);
    expect((west + east) / 2).toBeGreaterThanOrEqual(-180);
    expect((west + east) / 2).toBeLessThan(180);
  });

  it('covers a full-world view without collapsing longitude', () => {
    const crop = planRasterCrop([-180, -85, 180, 85], 0)!;
    expect(crop.coordinates[1][0] - crop.coordinates[0][0]).toBeGreaterThanOrEqual(360);
    expect(crop.width).toBeGreaterThanOrEqual(256);
    expect(crop.tiles.length).toBeGreaterThan(0);
  });

  it('reuses a bounded crop across world wraps only while it covers the view', () => {
    const previous = planRasterCrop([-118, 32, -116, 34], 7)!;
    expect(planRasterCrop([242, 32, 244, 34], 7, { previous })).toBe(previous);
    expect(planRasterCrop([10, 32, 12, 34], 7, { previous })).not.toBe(previous);
    expect(planRasterCrop([-118, 32, -116, 36], 7, { previous })).not.toBe(previous);
    expect(planRasterCrop([-118, 32, -117.5, 32.5], 7, { previous })).not.toBe(previous);
  });

  it('wraps canonical tile columns and rejects impossible crops', () => {
    expect(canonicalTileX(-1, 3)).toBe(7);
    expect(canonicalTileX(8, 3)).toBe(0);
    expect(planRasterCrop(ARMENIA, 10, { tileSize: 0 })).toBeNull();
    expect(planRasterCrop(ARMENIA, -1)).toBeNull();
    expect(planRasterCrop([Number.NaN, 0, 1, 1], 5)).toBeNull();
  });
});
