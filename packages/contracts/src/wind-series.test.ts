import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { seriesPartSlots, seriesPlaneBytes, seriesWindow, transposeSeriesWindow, untransposeSeriesWindow } from './wind-series.ts';

it('sizes windows to half a frame pack and parts to 32 MiB of whole chunks', () => {
  // Fine, field, lift and overview chunks as published, then the largest chunk a frame may hold.
  expect([40_960, 12_288, 6_144, 5_120, 256 * 1024].map(seriesWindow)).toEqual([6, 12, 12, 12, 1]);
  expect([40_960, 12_288, 6_144, 5_120, 256 * 1024].map(seriesPartSlots)).toEqual([136, 227, 455, 512, 128]);
  for (const bytes of [40_960, 12_288, 256 * 1024]) expect(seriesPartSlots(bytes) * seriesWindow(bytes) * bytes).toBeLessThanOrEqual(32 * 1024 * 1024);
});

it('names the plane count of fine, lift and field chunks', () => {
  expect(seriesPlaneBytes('fine')).toBe(10);
  expect(seriesPlaneBytes('lift-2')).toBe(6);
  expect(seriesPlaneBytes('lift-16')).toBe(6);
  expect(seriesPlaneBytes('field-cloud')).toBe(3);
  expect(seriesPlaneBytes('overview-2')).toBe(0);
  expect(seriesPlaneBytes('wind')).toBe(0);
});

/** A planar window whose frames share a plane: cell `i` of plane `p` is a gradient plus the frame index. */
function planarWindow(frames: number, cells: number, planeBytes: number): Uint8Array {
  const chunk = planeBytes * cells, bytes = new Uint8Array(frames * chunk);
  for (let frame = 0; frame < frames; frame++) for (let plane = 0; plane < planeBytes; plane++) {
    const at = frame * chunk + plane * cells;
    for (let cell = 0; cell < cells; cell++) bytes[at + cell] = (plane * 40 + (cell % 64) + frame) & 255;
  }
  return bytes;
}

it('round-trips plane order and gzip of fine, lift and field windows shrinks', () => {
  const cells = 4096;
  for (const [kind, frames] of [['fine', 6], ['lift-2', 12], ['field-cloud', 12]] as const) {
    const planeBytes = seriesPlaneBytes(kind), stored = planarWindow(frames, cells, planeBytes);
    const plane = transposeSeriesWindow(stored, frames, planeBytes);
    expect(untransposeSeriesWindow(plane, frames, planeBytes)).toEqual(stored);
    expect(gzipSync(plane).length).toBeLessThan(gzipSync(stored).length * 0.7);
  }
  const one = planarWindow(1, 32, 10);
  expect(transposeSeriesWindow(one, 1, 10)).toBe(one);
  expect(transposeSeriesWindow(one, 6, 0)).toBe(one);
  expect(() => transposeSeriesWindow(new Uint8Array(10), 2, 10)).toThrow(RangeError);
});
