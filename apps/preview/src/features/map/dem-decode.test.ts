import { describe, expect, it, vi } from 'vitest';
import { DEM_TILE_SIZE } from './dem';
import { decodeTerrarium, terrariumPixels } from './dem-decode';

function stubCanvas(rgba: Uint8ClampedArray | null) {
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      return rgba ? { drawImage() {}, getImageData: () => ({ data: rgba }) } : null;
    }
  });
}

describe('terrariumPixels / decodeTerrarium', () => {
  it.each([
    ['TypeError', () => new TypeError('The image could not be decoded')],
    ['InvalidStateError', () => new DOMException('corrupt image', 'InvalidStateError')],
    ['EncodingError', () => new DOMException('bad webp', 'EncodingError')],
    ['DataError', () => new DOMException('truncated blob', 'DataError')]
  ] as const)('treats %s from createImageBitmap as a corrupt image (null)', async (_label, makeError) => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw makeError(); }));
    expect(await terrariumPixels(new Blob(['bad']))).toBeNull();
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
    await expect(terrariumPixels(new Blob(['tile']))).rejects.toBe(failure);
    await expect(decodeTerrarium(new Blob(['tile']))).rejects.toBe(failure);
  });

  it('throws a capability error when createImageBitmap is missing', async () => {
    vi.stubGlobal('createImageBitmap', undefined);
    await expect(terrariumPixels(new Blob(['tile']))).rejects.toThrow('No decoder');
    await expect(decodeTerrarium(new Blob(['tile']))).rejects.toThrow('No decoder');
  });

  it('throws when the 2D canvas context is unavailable and closes the bitmap', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: DEM_TILE_SIZE, height: DEM_TILE_SIZE, close })));
    stubCanvas(null);
    await expect(terrariumPixels(new Blob(['tile']))).rejects.toThrow('No canvas');
    expect(close).toHaveBeenCalledOnce();
  });

  it('returns null for wrong dimensions or non-opaque pixels and decodes valid Terrarium heights', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 256, height: DEM_TILE_SIZE, close })));
    expect(await terrariumPixels(new Blob(['small']))).toBeNull();
    expect(close).toHaveBeenCalledOnce();

    const rgba = new Uint8ClampedArray(DEM_TILE_SIZE * DEM_TILE_SIZE * 4).fill(255);
    // Pixel 0: 1780 m (134 * 256 + 244 - 32768), Pixel 1: -86 m basin (127 * 256 + 170 - 32768), Pixel 2: deep ocean -> 0 m
    rgba.set([134, 244, 0, 255, 127, 170, 0, 255, 100, 0, 0, 255], 0);
    stubCanvas(rgba);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: DEM_TILE_SIZE, height: DEM_TILE_SIZE, close })));
    const heights = await decodeTerrarium(new Blob(['good']));
    expect(heights?.slice(0, 3)).toEqual(new Int16Array([1780, -86, 0]));

    rgba[3] = 254;
    expect(await terrariumPixels(new Blob(['transparent']))).toBeNull();
  });
});
