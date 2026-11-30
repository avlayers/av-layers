import { describe, expect, it, vi } from 'vitest';
import { LIFT_COLORS } from '@av/contracts/layers';
import { remapTileToBitmap } from './tile-remap';
import { remapRgbaInPlace } from './tile-remap-core';

function hexPixel(hex: string, alpha = 255): [number, number, number, number] {
  const clean = hex.slice(1);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
    alpha
  ];
}

describe('remapRgbaInPlace', () => {
  it('leaves Classic Soaring pixels completely unremapped so 22-step colors render verbatim', () => {
    const src = new Uint8ClampedArray([
      ...hexPixel(LIFT_COLORS[0]!),
      ...hexPixel(LIFT_COLORS[7]!),
      ...hexPixel(LIFT_COLORS[16]!)
    ]);
    const copy = new Uint8ClampedArray(src);
    remapRgbaInPlace(copy, 3, 1, 'classic');
    expect([...copy]).toEqual([...src]);
  });

  it('remaps server lift bins into warm Stone and burnished Slate colors while keeping clear pixels transparent', () => {
    const src = new Uint8ClampedArray([
      0, 0, 0, 0,
      ...hexPixel(LIFT_COLORS[1]!),
      ...hexPixel(LIFT_COLORS[12]!),
      ...hexPixel(LIFT_COLORS[18]!)
    ]);
    const stone = new Uint8ClampedArray(src);
    remapRgbaInPlace(stone, 4, 1, 'stone');
    expect(stone[3]).toBe(0);
    expect(stone[8]).toBeGreaterThan(stone[10]!);
    expect(stone[12]).toBeGreaterThan(stone[14]!);

    const slate = new Uint8ClampedArray(src);
    remapRgbaInPlace(slate, 4, 1, 'slate');
    expect(slate[3]).toBe(0);
    expect(slate[12]).toBeGreaterThan(slate[4]!);
    expect(slate[13]).toBeGreaterThan(slate[5]!);
  });

  it('draws stepped contour lines in Chart Topo', () => {
    // 4x1 gradient jumping from ~450m (bin 1) to ~1950m (bin 6)
    const gradient = new Uint8ClampedArray([
      ...hexPixel(LIFT_COLORS[1]!),
      ...hexPixel(LIFT_COLORS[1]!),
      ...hexPixel(LIFT_COLORS[6]!),
      ...hexPixel(LIFT_COLORS[6]!)
    ]);
    const chart = new Uint8ClampedArray(gradient);
    remapRgbaInPlace(chart, 4, 1, 'chart');
    // Boundary pixel crossing 500m contour step has boosted contour opacity
    expect(chart[7]).toBeGreaterThanOrEqual(195);
  });

  it('masks usable-lift-msl ground elevation pixels where usable-lift-agl is transparent', () => {
    const mslPixels = new Uint8ClampedArray([
      ...hexPixel(LIFT_COLORS[4]!),
      ...hexPixel(LIFT_COLORS[10]!)
    ]);
    const aglMask = new Uint8ClampedArray([
      0, 0, 0, 0,
      ...hexPixel(LIFT_COLORS[6]!, 255)
    ]);
    remapRgbaInPlace(mslPixels, 2, 1, 'stone', aglMask);
    expect(mslPixels[7]).toBeGreaterThan(100);
    expect(mslPixels[3]).toBeLessThan(mslPixels[7]!);
  });

  it('retires a worker that emits a fatal onerror and completes queued and subsequent jobs via fallback', async () => {
    const origWorker = globalThis.Worker;
    const origOffscreen = globalThis.OffscreenCanvas;
    const origCreateImageBitmap = globalThis.createImageBitmap;
    const origNav = globalThis.navigator;
    let terminated = 0;
    let postCalls = 0;

    class BrokenWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      postMessage() {
        postCalls++;
        queueMicrotask(() => {
          this.onerror?.({ message: 'Simulated fatal worker crash' } as ErrorEvent);
        });
      }
      terminate() {
        terminated++;
      }
    }

    class FakeOffscreenCanvas {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
      }
      getContext() {
        return {
          clearRect: () => {},
          drawImage: () => {},
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4),
            width: w,
            height: h
          }),
          putImageData: () => {}
        };
      }
      transferToImageBitmap() {
        return { width: this.width, height: this.height, close: () => {} } as unknown as ImageBitmap;
      }
    }

    vi.stubGlobal('navigator', { hardwareConcurrency: 1 });
    vi.stubGlobal('Worker', BrokenWorker);
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    vi.stubGlobal('createImageBitmap', async () => ({ width: 4, height: 4, close: () => {} } as unknown as ImageBitmap));

    try {
      const payload1 = new Uint8Array(64).buffer;
      const payload2 = new Uint8Array(64).buffer;
      const payload3 = new Uint8Array(64).buffer;

      const job1 = remapTileToBitmap(payload1, 'stone');
      const job2 = remapTileToBitmap(payload2, 'stone');
      const job3 = remapTileToBitmap(payload3, 'stone');

      await expect(job1).rejects.toThrow(/Simulated fatal worker crash/);
      await expect(job2).rejects.toThrow(/Simulated fatal worker crash/);
      // Queued job3 drains via workspace fallback once all pool workers fail
      const bmp3 = await job3;
      expect(bmp3.width).toBe(4);
      expect(terminated).toBe(2);
      expect(postCalls).toBe(2);

      // Subsequent jobs also run directly via fallback without dispatching to dead workers
      const bmp4 = await remapTileToBitmap(new Uint8Array(64).buffer, 'stone');
      expect(bmp4.width).toBe(4);
      expect(postCalls).toBe(2);
    } finally {
      vi.stubGlobal('Worker', origWorker);
      vi.stubGlobal('OffscreenCanvas', origOffscreen);
      vi.stubGlobal('createImageBitmap', origCreateImageBitmap);
      vi.stubGlobal('navigator', origNav);
    }
  });
});
