import { describe, expect, it } from 'vitest';
import fixture from '../../contracts/src/fixtures/lambert.json';
import { gridSchema, isCovered, sparseCoverageFromDense, type LambertConformalGrid } from '@av/contracts';
import { cellMask } from '~tests/science-fixtures.js';
import { planSample } from '@av/contracts/sample-reduction';
import { packedCellsFromRange, planShardedPackedSample, prepareShardedSamplePackLayout } from './sample-pack.js';
import { sampleGrid } from '~tests/sample-grid.js';

const grid = gridSchema.parse(fixture.grid) as LambertConformalGrid;
const count = grid.width * grid.height;
const mask = cellMask(grid);
const field = { values: Float32Array.from({ length: count }, (_, i) => 2 * (i % grid.width) + 3 * Math.floor(i / grid.width)), flags: new Uint8Array(count) };

describe('offline projected-grid scalar fixture', () => {
  it('samples an analytic native field at independent geographic control points', () => {
    expect(fixture.controlPoints.map(p => [sampleGrid(grid, field, p.lat, p.lon, 'precip-rate', mask).value, isCovered(mask, p.lat, p.lon)]))
      .toEqual(fixture.controlPoints.map(p => [expect.closeTo(2 * ((p.xM - grid.x0M) / grid.dxM) + 3 * ((p.yM - grid.y0M) / grid.dyM), 10), true]));
    expect([planSample(grid, 0, 0), isCovered(mask, 0, 0), isCovered({ ...mask, bounds: [-110, 35, -95, 50] }, 45, -90)]).toEqual([null, false, false]);
  });

  it('reuses index-space scalar packing without changing the wire record or doing geographic regridding', () => {
    const coverage = sparseCoverageFromDense({ width: grid.width, height: grid.height, wrapLongitude: grid.wrapLongitude, gridHash: 'a'.repeat(64), output: mask.output, halo: mask.halo });
    const layout = prepareShardedSamplePackLayout(grid, coverage.blockIds, 1), bytes = new Uint8Array(layout.byteLength), view = new DataView(bytes.buffer);
    for (let ordinal = 0; ordinal < layout.blockCount; ordinal++) {
      const block = layout.block(ordinal);
      for (let y = 0; y < block.height; y++) for (let x = 0; x < block.width; x++) {
        const index = (block.row + y) * grid.width + block.column + x;
        view.setFloat32(block.byteOffset + (y * block.width + x) * 5, field.values[index], true);
      }
    }
    const plan = planSample(grid, 45, -90)!, packed = planShardedPackedSample(layout, plan, [0]);
    const body = bytes.subarray(packed.byteRange.offset, packed.byteRange.offset + packed.byteRange.length);
    expect(packedCellsFromRange(packed, body, 0)).toEqual(plan.contributors.map(c => ({ value: field.values[c.index], flags: 0 })));
    expect(packed.byteRange.length).toBeLessThanOrEqual(19 * 5);
  });

});
