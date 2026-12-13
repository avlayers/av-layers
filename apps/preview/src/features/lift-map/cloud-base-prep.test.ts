import { describe, expect, it } from 'vitest';
import { STATUS_OUTSIDE, STATUS_UNAVAILABLE } from '@av/contracts/layers';
import { CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_LAND, CLOUD_MAYBE, CLOUD_SPREADS, CLOUD_TIER_SHIFT } from '@av/contracts/wind-data';
import { prepareCloudPlanes, sampleCloud, type CloudSample } from './cloud-base-prep';

const OFFSET = 1000;
/** A `size`×`size` mosaic, all blue land at `blueBase` m, with `cells` set as [x, y, tier, base, extra flag bits]. */
function mosaic(size: number, cells: readonly (readonly [number, number, number, number, number?])[], blueBase = 3000) {
  const values = new Uint16Array(size * size).fill(blueBase + OFFSET), flags = new Uint8Array(size * size).fill(CLOUD_LAND);
  for (const [x, y, tier, base, extra = CLOUD_LAND] of cells) { values[y * size + x] = base + OFFSET; flags[y * size + x] = (tier << CLOUD_TIER_SHIFT) | extra; }
  return prepareCloudPlanes(values, flags, size, size, OFFSET, 1);
}
const at = (planes: ReturnType<typeof mosaic>, x: number, y: number): CloudSample => sampleCloud(planes, x, y, { tier: 0, hills: false, base: 0 });

describe('Cloud base planes', () => {
  it('draws a lone cumulus cell at its centre and not a cell away', () => {
    const planes = mosaic(5, [[2, 2, CLOUD_CUMULUS, 1500]]);
    expect(at(planes, 2.5, 2.5)).toEqual({ tier: CLOUD_CUMULUS, hills: false, base: 1500 });
    expect(at(planes, 0.5, 2.5).tier).toBe(0);
    expect(at(planes, 0.5, 2.5).base).toBeNaN();
  });

  it('blends the base over drawn cells only, so a blue neighbour never bends it', () => {
    const planes = mosaic(6, [[2, 2, CLOUD_CUMULUS, 1500], [3, 2, CLOUD_CUMULUS, 1700]], 4000);
    const edge = at(planes, 3.0, 2.5);
    expect(edge.tier).toBe(CLOUD_CUMULUS);
    expect(edge.base).toBeGreaterThanOrEqual(1500);
    expect(edge.base).toBeLessThanOrEqual(1700);
  });

  it('keeps a maybe-only island with its own base, and spreads out inside the drawn cells', () => {
    const planes = mosaic(7, [[1, 1, CLOUD_MAYBE, 900], [5, 5, CLOUD_SPREADS, 2500]]);
    expect(at(planes, 1.5, 1.5)).toEqual({ tier: CLOUD_MAYBE, hills: false, base: 900 });
    expect(at(planes, 5.5, 5.5).tier).toBe(CLOUD_SPREADS);
  });

  it('marks hilltops under drawn cloud only, and not past the coastline', () => {
    const sea = 0, hills = CLOUD_HILLS | CLOUD_LAND;
    const planes = mosaic(7, [[2, 2, CLOUD_MAYBE, 1200, hills], [3, 2, 0, 1200, hills], [0, 0, CLOUD_MAYBE, 1200, CLOUD_HILLS], [1, 0, 0, 1200, sea], [0, 1, 0, 1200, sea], [1, 1, 0, 1200, sea]]);
    expect(at(planes, 2.5, 2.5)).toMatchObject({ tier: CLOUD_MAYBE, hills: true });
    expect(at(planes, 3.5, 2.5)).toMatchObject({ tier: 0, hills: false });
    expect(at(planes, 3.0, 2.5).hills).toBe(at(planes, 3.0, 2.5).tier > 0);
    expect(at(planes, 0.5, 0.5).hills).toBe(false);
  });

  it('leaves a hole where cumulus surrounds a cell without data', () => {
    const cells = [];
    for (let y = 1; y < 6; y++) for (let x = 1; x < 6; x++) cells.push([x, y, CLOUD_CUMULUS, 1500] as const);
    const values = new Uint16Array(49).fill(3000 + OFFSET), flags = new Uint8Array(49).fill(CLOUD_LAND);
    for (const [x, y, tier, base] of cells) { values[y * 7 + x] = base + OFFSET; flags[y * 7 + x] = (tier << CLOUD_TIER_SHIFT) | CLOUD_LAND; }
    flags[3 * 7 + 3] = STATUS_UNAVAILABLE;
    const planes = prepareCloudPlanes(values, flags, 7, 7, OFFSET, 1);
    expect(at(planes, 3.5, 3.5).tier).toBe(0);
    expect(at(planes, 2.5, 3.5).tier).toBe(CLOUD_CUMULUS);
  });

  it('draws nothing on cells outside the data', () => {
    const values = new Uint16Array(4).fill(2000), flags = new Uint8Array(4).fill((CLOUD_CUMULUS << CLOUD_TIER_SHIFT) | STATUS_OUTSIDE);
    expect(at(prepareCloudPlanes(values, flags, 2, 2, OFFSET, 1), 1, 1).tier).toBe(0);
  });
});
