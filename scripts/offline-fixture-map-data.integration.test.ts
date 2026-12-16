import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { STATUS_MASK, STATUS_VALID } from '@av/contracts/layers';
import { FINE_CELL, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, WIND_FINE_CELL_BYTES, WIND_FRAME_VERSION, WIND_INDEX_ENTRIES, assertWindFrameLayout, decodeLift, fromBytePlanes, liftOverviewStrides, parseWindFrame } from '@av/contracts/wind-data';
import { validateChunk, validFineCell } from '../packages/client/src/client-wind-sampling.ts';
import { offlinePreviewFixture } from './fixtures/offline-preview.ts';

let fixture: Awaited<ReturnType<typeof offlinePreviewFixture>>;
let local: Awaited<ReturnType<typeof fixture.copy>>;
beforeAll(async () => { fixture = await offlinePreviewFixture(); local = await fixture.copy(); }, 120_000);
afterAll(async () => { await local?.dispose(); await fixture?.dispose(); });

/** A written shard with each byte-plane (v5+) chunk interleaved again. */
function interleaved(bytes: Uint8Array, chunkBytes: number, cellBytes: number): DataView {
  const out = new Uint8Array(bytes.length);
  for (let at = 0; at < bytes.length; at += chunkBytes) out.set(fromBytePlanes(bytes.subarray(at, at + chunkBytes), cellBytes), at);
  return new DataView(out.buffer);
}

it('writes v6 map-data with valid fine cells and a lift pyramid that reduces the fine lift', async () => {
  const { manifest, native, fine } = local, base = join(local.root, `builds/${manifest.model}/${manifest.buildId}/map-data`);
  expect(manifest.mapData).toBeDefined();
  for (const { id } of manifest.frames.slice(0, 1)) {
    const descriptor = parseWindFrame(await readFile(join(base, `${id}.json`)));
    expect(descriptor.version).toBe(WIND_FRAME_VERSION);
    expect(() => assertWindFrameLayout(descriptor, { native: native.grid, fine: fine.grid })).not.toThrow();
    expect(descriptor.lift.map(level => level.stride)).toEqual(liftOverviewStrides(fine.grid));
    const fineBytes = await readFile(join(base, id, 'fine-0.bin')), fineView = interleaved(fineBytes, 64 * 64 * WIND_FINE_CELL_BYTES, WIND_FINE_CELL_BYTES);
    let valid = 0;
    for (let pos = 0; pos < fineBytes.length; pos += WIND_FINE_CELL_BYTES) {
      expect(validFineCell(fineView, pos)).toBe(true);
      if ((fineView.getUint8(pos + FINE_CELL.mslFlags) & STATUS_MASK) === STATUS_VALID) valid++;
    }
    expect(valid).toBeGreaterThan(0);
    for (const level of descriptor.lift) {
      for (const [page, shard] of level.shards.entries()) {
        const bytes = await readFile(join(base, id, `lift-${level.stride}-${page}.bin`));
        expect(bytes.length).toBe(shard.count * LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES);
        for (let tile = 0; tile < shard.count; tile++) validateChunk(`lift-${level.stride}`, bytes.subarray(tile * 6144, (tile + 1) * 6144), 0, 0, false, true);
      }
    }
    // A level-2 cell whose four fine cells are valid output cells holds their rounded mean MSL lift.
    expect(fine.grid.width).toBeGreaterThanOrEqual(2);
    const lift2View = interleaved(await readFile(join(base, id, 'lift-2-0.bin')), LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_CELL_BYTES);
    const fineSize = 64, columns = Math.ceil(fine.grid.width / 2);
    let checked = 0;
    for (let cy = 0; cy < Math.min(LIFT_OVERVIEW_TILE_SIZE, Math.ceil(fine.grid.height / 2)); cy++) for (let cx = 0; cx < Math.min(LIFT_OVERVIEW_TILE_SIZE, columns); cx++) {
      const inputs = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dy]) => (2 * cy + dy!) * fineSize + 2 * cx + dx!).map(cell => cell * WIND_FINE_CELL_BYTES);
      if (!inputs.every(pos => (fineView.getUint8(pos + FINE_CELL.packed) & 16) && (fineView.getUint8(pos + FINE_CELL.mslFlags) & STATUS_MASK) === STATUS_VALID)) continue;
      const mean = Math.round(inputs.reduce((total, pos) => total + decodeLift(fineView.getUint16(pos + FINE_CELL.liftMsl, true)), 0) / 4);
      const pos = (cy * LIFT_OVERVIEW_TILE_SIZE + cx) * LIFT_OVERVIEW_CELL_BYTES;
      expect(lift2View.getUint8(pos + 4) & STATUS_MASK).toBe(STATUS_VALID);
      expect(decodeLift(lift2View.getUint16(pos, true))).toBe(mean);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
    expect(descriptor.fine[0]!.count).toBeLessThanOrEqual(WIND_INDEX_ENTRIES);
  }
});
