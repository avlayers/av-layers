import { describe, expect, it, vi } from 'vitest';
import { LIFT_COLORS } from '@av/contracts/layers';
import { remapTileToBitmap } from './tile-remap';
import { decodeAndRemapBitmap, type RemapBitmapWorkspace } from './tile-remap-core';
import { remapRgbaInPlace } from '../lift-map/palette-ramp';

function hexPixel(hex: string, alpha = 255): [number, number, number, number] {
  return [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16)).concat(alpha) as [number, number, number, number];
}
/** RGBA pixels of the given lift bins; `null` is a clear pixel. */
const liftPixels = (...bins: (number | null)[]) => new Uint8ClampedArray(bins.flatMap(bin => bin === null ? [0, 0, 0, 0] : hexPixel(LIFT_COLORS[bin]!)));

describe('remapRgbaInPlace', () => {
  it('leaves Classic Soaring pixels completely unremapped so 22-step colors render verbatim', () => {
    const src = liftPixels(0, 7, 16), copy = new Uint8ClampedArray(src);
    remapRgbaInPlace(copy, 3, 1, 'classic');
    expect([...copy]).toEqual([...src]);
  });

  it('remaps server lift bins into warm Stone and burnished Slate colors while keeping clear pixels transparent', () => {
    const src = liftPixels(null, 1, 12, 18), stone = new Uint8ClampedArray(src), slate = new Uint8ClampedArray(src);
    remapRgbaInPlace(stone, 4, 1, 'stone');
    expect(stone[3]).toBe(0);
    expect(stone[8]).toBeGreaterThan(stone[10]!);
    expect(stone[12]).toBeGreaterThan(stone[14]!);
    remapRgbaInPlace(slate, 4, 1, 'slate');
    expect(slate[3]).toBe(0);
    expect(slate[12]).toBeGreaterThan(slate[4]!);
    expect(slate[13]).toBeGreaterThan(slate[5]!);
  });

  it('draws stepped contour lines in Chart Topo', () => {
    // A 4×1 gradient jumping from about 450 m (bin 1) to 1950 m (bin 6).
    const chart = liftPixels(1, 1, 6, 6);
    remapRgbaInPlace(chart, 4, 1, 'chart');
    // The boundary pixel crossing the 500 m step has a boosted contour opacity.
    expect(chart[7]).toBeGreaterThanOrEqual(195);
  });

  it('masks usable-lift-msl ground elevation pixels where usable-lift-agl is transparent', () => {
    const mslPixels = liftPixels(4, 10);
    remapRgbaInPlace(mslPixels, 2, 1, 'stone', liftPixels(null, 6));
    expect(mslPixels[7]).toBeGreaterThan(100);
    expect(mslPixels[3]).toBeLessThan(mslPixels[7]!);
  });

  it('produces identical RGBA output on empty and sparse tiles with ROI bounding-box culling', () => {
    const empty = new Uint8ClampedArray(64 * 64 * 4);
    remapRgbaInPlace(empty, 64, 64, 'stone');
    expect(empty.every(v => v === 0)).toBe(true);
    const sparse = new Uint8ClampedArray(64 * 64 * 4);
    const hex = LIFT_COLORS[8]!.replace('#', ''), rgba = [0, 2, 4].map(at => Number.parseInt(hex.slice(at, at + 2), 16)).concat(255);
    for (let y = 24; y < 32; y++) for (let x = 20; x < 28; x++) sparse.set(rgba, (y * 64 + x) * 4);
    remapRgbaInPlace(sparse, 64, 64, 'stone');
    // The patch interior is opaque and remapped; far corners stay 0.
    expect(sparse[(28 * 64 + 24) * 4 + 3]).toBeGreaterThan(150);
    expect(sparse[3]).toBe(0);
    expect(sparse[(63 * 64 + 63) * 4 + 3]).toBe(0);
  });

  it('retires a worker that emits a fatal onerror and completes queued and subsequent jobs via fallback', async () => {
    let terminated = 0, postCalls = 0;
    class BrokenWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      postMessage() { postCalls++; queueMicrotask(() => { this.onerror?.({ message: 'Simulated fatal worker crash' } as ErrorEvent); }); }
      terminate() { terminated++; }
    }
    class FakeOffscreenCanvas {
      constructor(public width: number, public height: number) {}
      getContext() {
        return { clearRect: () => {}, drawImage: () => {}, putImageData: () => {},
          getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }) };
      }
      transferToImageBitmap() { return { width: this.width, height: this.height, close: () => {} } as unknown as ImageBitmap; }
    }
    vi.stubGlobal('navigator', { hardwareConcurrency: 1 });
    vi.stubGlobal('Worker', BrokenWorker);
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    vi.stubGlobal('createImageBitmap', async () => ({ width: 4, height: 4, close: () => {} } as unknown as ImageBitmap));
    try {
      const [job1, job2, job3] = [0, 1, 2].map(() => remapTileToBitmap(new Uint8Array(64).buffer, 'stone'));
      await expect(job1).rejects.toThrow(/Simulated fatal worker crash/);
      await expect(job2).rejects.toThrow(/Simulated fatal worker crash/);
      // The queued job3 drains through the fallback once every pool worker fails.
      expect((await job3).width).toBe(4);
      expect(terminated).toBe(2);
      expect(postCalls).toBe(2);
      // Later jobs run on the fallback without dispatching to dead workers.
      expect((await remapTileToBitmap(new Uint8Array(64).buffer, 'stone')).width).toBe(4);
      expect(postCalls).toBe(2);
    } finally { vi.unstubAllGlobals(); }
  });
});


it('uses an empty AGL tile as the cleared MSL fallback without decoding ground colours', async () => {
  const clear = { width: 256, height: 256, close: vi.fn() } as unknown as ImageBitmap;
  const decode = vi.fn(async () => clear);
  vi.stubGlobal('createImageBitmap', decode);
  try {
    expect(await decodeAndRemapBitmap({} as RemapBitmapWorkspace, new ArrayBuffer(64), 'stone', new ArrayBuffer(44))).toBe(clear);
    expect(decode).toHaveBeenCalledOnce();
    expect((decode.mock.calls[0] as unknown as [Blob])[0].size).toBe(44);
  } finally { vi.unstubAllGlobals(); }
});

it('rejects a broken AGL mask and releases decoded MSL pixels', async () => {
  const close = vi.fn(), decode = vi.fn().mockResolvedValueOnce({ width: 256, height: 256, close }).mockRejectedValueOnce(new Error('Broken mask'));
  vi.stubGlobal('createImageBitmap', decode);
  try {
    await expect(decodeAndRemapBitmap({} as RemapBitmapWorkspace, new ArrayBuffer(64), 'stone', new ArrayBuffer(64))).rejects.toThrow('Broken mask');
    expect(close).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});
