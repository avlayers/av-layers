import { describe, expect, it, vi } from 'vitest';
import { decodeTerrarium, TERRAIN_TILE_SIZE, terrariumHeights, validateTerrarium } from './terrain.ts';

function stubCanvas(rgba: Uint8ClampedArray | null) {
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      return rgba ? { drawImage() {}, getImageData: () => ({ data: rgba }) } : null;
    }
  });
}

function opaqueTile(fallbackM = 100): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4);
  const encoded = fallbackM + 32_768;
  const r = encoded >> 8;
  const g = encoded & 255;
  for (let i = 0; i < TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

describe('@av/client/terrain', () => {
  it('converts Terrarium RGBA to whole metres, keeping below-sea-level land and clamping deep ocean to 0 m', () => {
    // 0 m, 1780 m, -86 m (Death Valley), -500 m (basin floor), -501 m (deep ocean -> 0), -7168 m (ocean -> 0)
    const rgba = [
      128, 0, 0, 255,
      134, 244, 99, 255,
      127, 170, 0, 255,
      126, 12, 0, 255,
      126, 11, 0, 255,
      100, 0, 0, 255
    ];
    expect([...terrariumHeights(rgba)]).toEqual([0, 1780, -86, -500, 0, 0]);
  });

  it.each([
    ['TypeError', () => new TypeError('The image could not be decoded')],
    ['InvalidStateError', () => new DOMException('corrupt image', 'InvalidStateError')],
    ['EncodingError', () => new DOMException('bad webp', 'EncodingError')],
    ['DataError', () => new DOMException('truncated blob', 'DataError')]
  ] as const)('treats %s from createImageBitmap as a corrupt image', async (_label, makeError) => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw makeError(); }));
    expect(await validateTerrarium(new Blob(['bad']))).toBe(false);
    expect(await decodeTerrarium(new Blob(['bad']))).toBeNull();
  });

  it.each([
    ['NotSupportedError', () => new DOMException('decoder unavailable', 'NotSupportedError')],
    ['SecurityError', () => new DOMException('blocked', 'SecurityError')],
    ['AbortError', () => new DOMException('aborted', 'AbortError')],
    ['QuotaExceededError', () => new DOMException('quota', 'QuotaExceededError')],
    ['generic Error', () => new Error('unexpected decode failure')]
  ] as const)('re-throws %s from createImageBitmap', async (_label, makeError) => {
    const failure = makeError();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw failure; }));
    await expect(validateTerrarium(new Blob(['tile']))).rejects.toBe(failure);
    await expect(decodeTerrarium(new Blob(['tile']))).rejects.toBe(failure);
  });

  it('throws a capability error when createImageBitmap is missing', async () => {
    vi.stubGlobal('createImageBitmap', undefined);
    await expect(validateTerrarium(new Blob(['tile']))).rejects.toThrow('No decoder');
    await expect(decodeTerrarium(new Blob(['tile']))).rejects.toThrow('No decoder');
  });

  it('throws when the 2D canvas context is unavailable or no canvas exists, closing the bitmap', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: TERRAIN_TILE_SIZE, height: TERRAIN_TILE_SIZE, close })));
    stubCanvas(null);
    await expect(validateTerrarium(new Blob(['tile']))).rejects.toThrow('No canvas');
    await expect(decodeTerrarium(new Blob(['tile']))).rejects.toThrow('No canvas');
    expect(close).toHaveBeenCalledTimes(2);

    vi.stubGlobal('OffscreenCanvas', undefined);
    vi.stubGlobal('document', undefined);
    await expect(decodeTerrarium(new Blob(['tile']))).rejects.toThrow('No canvas');
    expect(close).toHaveBeenCalledTimes(3);
  });

  it.each([
    [256, 256],
    [256, TERRAIN_TILE_SIZE],
    [TERRAIN_TILE_SIZE, 256],
    [513, TERRAIN_TILE_SIZE],
    [TERRAIN_TILE_SIZE, 513]
  ] as const)('rejects wrong %i×%i dimensions and closes the bitmap', async (width, height) => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width, height, close })));
    stubCanvas(opaqueTile());
    expect(await validateTerrarium(new Blob(['wrong-size']))).toBe(false);
    expect(await decodeTerrarium(new Blob(['wrong-size']))).toBeNull();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['first', 3, 0],
    ['first', 3, 128],
    ['first', 3, 254],
    ['last', TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4 - 1, 0],
    ['last', TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4 - 1, 128],
    ['last', TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4 - 1, 254]
  ] as const)('rejects %s pixel with alpha %i and closes the bitmap', async (_pos, index, alpha) => {
    const close = vi.fn();
    const rgba = opaqueTile(1000);
    rgba[index] = alpha;
    stubCanvas(rgba);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: TERRAIN_TILE_SIZE, height: TERRAIN_TILE_SIZE, close })));
    expect(await validateTerrarium(new Blob(['alpha']))).toBe(false);
    expect(await decodeTerrarium(new Blob(['alpha']))).toBeNull();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('decodes byte-identical valid heights with OffscreenCanvas and document canvas fallback', async () => {
    const rgba = opaqueTile(100);
    rgba.set([134, 244, 0, 255, 127, 170, 0, 255, 126, 12, 0, 255, 126, 11, 0, 255, 100, 0, 0, 255, 128, 0, 0, 255], 0);
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: TERRAIN_TILE_SIZE, height: TERRAIN_TILE_SIZE, close })));

    // 1. With OffscreenCanvas
    stubCanvas(rgba);
    expect(await validateTerrarium(new Blob(['good']))).toBe(true);
    const viaOffscreen = await decodeTerrarium(new Blob(['good']));
    expect(viaOffscreen).toBeInstanceOf(Int16Array);
    expect(viaOffscreen?.length).toBe(TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE);
    expect(viaOffscreen?.slice(0, 6)).toEqual(new Int16Array([1780, -86, -500, 0, 0, 0]));
    expect(viaOffscreen?.[TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE - 1]).toBe(100);

    // 2. Without OffscreenCanvas (document.createElement('canvas'))
    const docCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage() {}, getImageData: () => ({ data: rgba }) })
    };
    vi.stubGlobal('OffscreenCanvas', undefined);
    vi.stubGlobal('document', { createElement: () => docCanvas });
    expect(await validateTerrarium(new Blob(['good']))).toBe(true);
    const viaDocument = await decodeTerrarium(new Blob(['good']));
    expect([docCanvas.width, docCanvas.height]).toEqual([TERRAIN_TILE_SIZE, TERRAIN_TILE_SIZE]);
    expect(viaDocument).toEqual(viaOffscreen);
    expect(close).toHaveBeenCalledTimes(4);
  });

  it('reuses a single scratch canvas with copy compositing and recreates after context loss', async () => {
    const ops: string[] = [];
    let activeFill: readonly [number, number, number, number] = [130, 0, 0, 255];
    let lost = false;
    const pixels = new Uint8ClampedArray(TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4);
    const makeCtx = () => {
      const ctx = {
        globalCompositeOperation: 'source-over',
        isContextLost: () => lost,
        drawImage: vi.fn(() => {
          ops.push(ctx.globalCompositeOperation);
          for (let i = 0; i < TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE; i++) {
            if (ctx.globalCompositeOperation === 'copy' || activeFill[3] > 0) {
              pixels[i * 4] = activeFill[0];
              pixels[i * 4 + 1] = activeFill[1];
              pixels[i * 4 + 2] = activeFill[2];
              pixels[i * 4 + 3] = activeFill[3];
            }
          }
        }),
        getImageData: vi.fn(() => ({ data: pixels }))
      };
      return ctx;
    };
    let lastCtx = makeCtx();
    const canvasCtor = vi.fn(function (this: { getContext: ReturnType<typeof vi.fn> }) {
      lastCtx = makeCtx();
      this.getContext = vi.fn(() => lastCtx);
    });
    const close = vi.fn();
    vi.stubGlobal('OffscreenCanvas', canvasCtor);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: TERRAIN_TILE_SIZE, height: TERRAIN_TILE_SIZE, close })));

    const first = await decodeTerrarium(new Blob(['a']));
    expect(first?.[0]).toBe(512);

    // Transparent tile must overwrite the reused canvas via 'copy' and fail opacity validation.
    activeFill = [0, 0, 0, 0];
    lastCtx.globalCompositeOperation = 'source-over';
    expect(await decodeTerrarium(new Blob(['b']))).toBeNull();
    expect(canvasCtor).toHaveBeenCalledTimes(1);

    // Lost context forces canvas recreation.
    lost = true;
    activeFill = [130, 0, 0, 255];
    const third = await decodeTerrarium(new Blob(['c']));
    expect(third?.[0]).toBe(512);
    expect(canvasCtor).toHaveBeenCalledTimes(2);
    expect(ops).toEqual(['copy', 'copy', 'copy']);
    expect(close).toHaveBeenCalledTimes(3);
  });
});
