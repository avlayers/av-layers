import { describe, expect, it, vi } from 'vitest';
import { withProbe } from '~tests/terrain-canvas';
import { terrariumHeights } from '@av/client/terrain';
import { squareAround, WORLD, xy, type Box } from '@av/pilot';
import { until } from '../../test/until.ts';
import { blank, ready, valueOf } from '../reading.ts';
import { createGround, readPicture, TILE, tilesFor } from './ground.ts';
import { RequestCache } from './requests.ts';
import { createStallTimeout } from '@av/client';

const at = xy(47, 11);
const around = (reach: number): Box => squareAround(at, reach);
/** A plane that rises to the east by one metre per unit. */
const plane = (z: number, x: number): Int16Array =>
  Int16Array.from(
    { length: TILE * TILE },
    (_, n) => Math.round(((x + ((n % TILE) + 0.5) / TILE) * WORLD) / 2 ** z - at[0]) + 1000
  );

describe('terrain from height tiles', () => {
  it('uses the coarsest sufficient tiles, limited in number', () => {
    expect([tilesFor(around(14), 60).zoom, tilesFor(around(14), 75).zoom, tilesFor(around(450), 110).zoom]).toEqual([
      10, 10, 9
    ]);
    /* never coarser than requested, unless that needs too many tiles */
    for (const cell of [30, 60, 75, 110, 300]) {
      const { zoom } = tilesFor(around(14), cell);
      const metres = (40_075_016 * Math.cos((47 * Math.PI) / 180)) / 2 ** zoom / TILE;
      expect(metres).toBeLessThanOrEqual(cell);
    }
    expect(tilesFor(around(20_000), 100).tiles.length).toBeLessThanOrEqual(20);
  });
  it('interpolates between pixels and across tiles', async () => {
    const fetchTile = vi.fn(async (url: string | URL | Request) => new Response(String(url)));
    const requests = new RequestCache();
    const ground = createGround(
      requests,
      (z, x, y) => `${z}/${x}/${y}`,
      async blob => {
        const [z, x] = (await blob.text()).split('/').map(Number);
        return plane(z!, x!);
      },
      fetchTile as typeof fetch
    );
    expect(ground(around(800), 150).state).toBe('loading');
    const relief = await until(() => {
      const value = valueOf(ground(around(800), 150));
      expect(value).not.toBeNull();
      return value!;
    });
    for (let x = at[0] - 790; x < at[0] + 790; x += 37)
      expect(relief.at(x, at[1]), String(x)).toBeCloseTo(1000 + x - at[0], -0.5);
    expect(relief.at(at[0] - 5000, at[1])).toBeNull();
    const asked = fetchTile.mock.calls.length;
    expect(valueOf(ground(around(790), 150))).toBe(relief);
    expect(fetchTile.mock.calls.length).toBe(asked);
  });
  /** Terrain with some of its tiles, by the HTTP status of each zoom level. */
  const some = (statusOf: (z: number) => number, heights = plane) =>
    createGround(
      new RequestCache(),
      (z, x, y) => `${z}/${x}/${y}`,
      async blob => {
        const [z, x] = (await blob.text()).split('/').map(Number);
        return heights(z!, x!);
      },
      async url => {
        const status = statusOf(Number(String(url).split('/')[0]));
        return new Response(status === 200 ? String(url) : null, { status, headers: { 'content-length': '0' } });
      }
    );
  it.each([404, 204])('is sea where finer tiles return %i and a coarse tile confirms open water', async status => {
    const sea = some(
      z => (z > 3 ? status : 200),
      () => new Int16Array(TILE * TILE)
    );
    await until(() => expect(valueOf(sea(around(20), 100))?.at(...at)).toBe(0));
  });
  it.each([
    ['the server has no tiles at all', () => 404],
    ['the server has no content for any tile', () => 204],
    ['the server has only very coarse tiles of the land', z => (z > 5 ? 404 : 200)]
  ] as readonly (readonly [string, (z: number) => number])[])(
    'is unknown, and not sea or a plain, if %s',
    async (_name, statusOf) => {
      const ground = some(statusOf);
      await until(() => expect(ground(around(20), 100)).toMatchObject({ state: 'blank', why: 'failed' }));
    }
  );
  it('is unknown where a tile is broken', async () => {
    const broken = createGround(
      new RequestCache(),
      () => 'x',
      async () => null,
      async () => new Response('x')
    );
    await until(() => expect(broken(around(20), 100)).toMatchObject({ state: 'blank', why: 'failed' }));
  });
  it('uses a coarser tile where the fine one does not exist, with interpolation', async () => {
    const ground = some(z => (z > 7 ? 404 : 200));
    const relief = await until(() => {
      const value = valueOf(ground(around(150), 100));
      expect(value).not.toBeNull();
      return value!;
    });
    for (let x = at[0] - 140; x < at[0] + 140; x += 13)
      expect(Math.abs(relief.at(x, at[1])! - (1000 + x - at[0])), String(x)).toBeLessThan(3);
    expect(valueOf(ground(around(150), 100))).toBe(relief);
    /* a coarser tile that failed does not mean sea */
    const cut = some(z => (z > 7 ? 404 : 503));
    await until(() => expect(cut(around(150), 100)).toMatchObject({ state: 'blank', why: 'failed' }));
  });
  it('uses a coarser tile until the server answers, if the phone does not have the fine one', async () => {
    let isOffline = true;
    const requests = new RequestCache(() => !isOffline);
    const asked: string[] = [];
    const ground = createGround(
      requests,
      (z, x, y) => `${z}/${x}/${y}`,
      async blob => {
        const [z, x] = (await blob.text()).split('/').map(Number);
        return plane(z!, x!);
      },
      async url => {
        asked.push(String(url));
        /* the service worker answers without headers */
        return Number(String(url).split('/')[0]) > 7 && isOffline
          ? new Response(null, { status: 404 })
          : new Response(String(url));
      }
    );
    const isReady = () =>
      until(() => {
        expect(valueOf(ground(around(150), 100))).not.toBeNull();
      });
    await isReady();
    asked.length = 0;
    isOffline = false;
    requests.retry();
    await until(() => {
      ground(around(150), 100);
      expect(asked.map(path => path.split('/')[0])).toContain(String(tilesFor(around(150), 100).zoom));
    });
  });
  it('has a gap for a failed tile, and is a new object once it has loaded', async () => {
    let isDown = true;
    const requests = new RequestCache();
    const ground = createGround(
      requests,
      (z, x, y) => `${z}/${x}/${y}`,
      async blob => {
        const [z, x] = (await blob.text()).split('/').map(Number);
        return plane(z!, x!);
      },
      async url => {
        const [east] = tilesFor(around(800), 150).tiles.at(-1)!;
        return isDown && String(url).split('/')[1] === String(east)
          ? new Response('', { status: 503 })
          : new Response(String(url));
      }
    );
    const ask = () => ground(around(800), 150);
    ask();
    await until(() => {
      expect(ask()).toMatchObject({ state: 'ready', rest: blank('failed') });
    });
    const holed = valueOf(ask())!;
    expect([holed.at(at[0] - 790, at[1]) === null, holed.at(at[0] + 790, at[1])]).toEqual([false, null]);
    isDown = false;
    requests.retry();
    await until(() => {
      expect(ask()).toEqual(ready(valueOf(ask())));
      expect(valueOf(ask())?.at(at[0] + 790, at[1])).toBeCloseTo(1790, -0.5);
    });
    expect(valueOf(ask())).not.toBe(holed);
  });
  it('decodes colours and limits the depth of the sea', () => {
    expect([...terrariumHeights([128, 0, 0, 255, 134, 244, 99, 255, 127, 170, 0, 255, 100, 0, 0, 255])]).toEqual([
      0, 1780, -86, 0
    ]);
  });
  it.each([
    ['TypeError', () => new TypeError('The image could not be decoded')],
    ['InvalidStateError', () => new DOMException('corrupt image', 'InvalidStateError')],
    ['EncodingError', () => new DOMException('bad webp', 'EncodingError')],
    ['DataError', () => new DOMException('truncated blob', 'DataError')]
  ] as const)('treats %s from createImageBitmap as a broken picture', async (_label, makeError) => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw makeError();
      })
    );
    expect(await readPicture(new Blob(['bad']))).toBeNull();
  });
  it.each([
    ['NotSupportedError', () => new DOMException('decoder unavailable', 'NotSupportedError')],
    ['SecurityError', () => new DOMException('blocked', 'SecurityError')],
    ['AbortError', () => new DOMException('aborted', 'AbortError')],
    ['QuotaExceededError', () => new DOMException('quota', 'QuotaExceededError')],
    ['generic Error', () => new Error('unexpected decode failure')]
  ] as const)('re-throws %s from createImageBitmap', async (_label, makeError) => {
    const failure = makeError();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw failure;
      })
    );
    await expect(readPicture(new Blob(['tile']))).rejects.toBe(failure);
  });
  it('cancels discarded non-OK and 404 response bodies', async () => {
    const cancelled: string[] = [];
    const fetchImpl: typeof fetch = async url => {
      const path = String(url);
      const body = new ReadableStream<Uint8Array>({
        cancel() {
          cancelled.push(path);
        }
      });
      return new Response(body, { status: 404, headers: { 'content-type': 'text/plain' } });
    };
    const wrapped = createStallTimeout()(fetchImpl);
    const ground = createGround(
      new RequestCache(),
      (z, x, y) => `${z}/${x}/${y}`,
      async () => new Int16Array(TILE * TILE),
      wrapped
    );
    await until(() => expect(ground(around(20), 100)).toEqual(blank('failed')));
    expect(cancelled.length).toBeGreaterThan(0);
  });
  it('reuses a single 512x512 scratch canvas with globalCompositeOperation = copy and recreates on context loss', async () => {
    const ops: string[] = [];
    let activeFill = [130, 0, 0, 255];
    let lost = false;
    const pixels = new Uint8ClampedArray(TILE * TILE * 4);
    const makeCtx = () => {
      const ctx = {
        globalCompositeOperation: 'source-over',
        isContextLost: () => lost,
        drawImage: vi.fn(() => {
          ops.push(ctx.globalCompositeOperation);
          /* Simulate copy vs source-over: with 'copy' even alpha=0 overwrites previous pixels */
          for (let i = 0; i < TILE * TILE; i++) {
            if (ctx.globalCompositeOperation === 'copy' || activeFill[3]! > 0) {
              pixels[i * 4] = activeFill[0]!;
              pixels[i * 4 + 1] = activeFill[1]!;
              pixels[i * 4 + 2] = activeFill[2]!;
              pixels[i * 4 + 3] = activeFill[3]!;
            }
          }
        }),
        getImageData: vi.fn(() => ({ data: pixels }))
      };
      return withProbe(ctx);
    };
    let lastCtx = makeCtx();
    const canvasCtor = vi.fn(function (this: { getContext: ReturnType<typeof vi.fn> }) {
      lastCtx = makeCtx();
      this.getContext = vi.fn(() => lastCtx);
    });
    const closed = vi.fn();
    const createBitmap = vi.fn(async () => ({ width: TILE, height: TILE, close: closed }));
    vi.stubGlobal('OffscreenCanvas', canvasCtor);
    vi.stubGlobal('createImageBitmap', createBitmap);
    try {
      const first = await readPicture(new Blob(['a']));
      expect(first?.[0]).toBe(512);
      /* Second tile has transparent pixels (0,0,0,0) — must overwrite via copy and be rejected, not bleed 512 m */
      activeFill = [0, 0, 0, 0];
      lastCtx.globalCompositeOperation = 'source-over';
      const second = await readPicture(new Blob(['b']));
      expect(second).toBeNull();
      expect(canvasCtor).toHaveBeenCalledTimes(2); // the probe and the scratch canvas

      /* Lost context forces recreation */
      lost = true;
      activeFill = [130, 0, 0, 255];
      const third = await readPicture(new Blob(['c']));
      expect(third?.[0]).toBe(512);
      expect(canvasCtor).toHaveBeenCalledTimes(4);
      expect(ops).toEqual(['copy', 'copy', 'copy']);
      expect(closed).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  const flatRgba = (m: number, alpha = 255, index = TILE * TILE * 4 - 1): Uint8ClampedArray => {
    const data = new Uint8ClampedArray(TILE * TILE * 4);
    const v = m + 32_768;
    for (let i = 0; i < TILE * TILE; i++) data.set([v >> 8, v & 255, 0, 255], i * 4);
    data[index] = alpha;
    return data;
  };
  const stubPicture = (
    frames: Record<string, Uint8ClampedArray> | null,
    width = TILE,
    height = TILE
  ): ReturnType<typeof vi.fn> => {
    const close = vi.fn();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (blob: Blob) => ({ kind: await blob.text(), width, height, close }))
    );
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        private kind = 'ok';
        getContext = () =>
          frames &&
          withProbe({
            drawImage: (img: { kind: string }) => {
              this.kind = img.kind;
            },
            getImageData: () => ({ data: frames[this.kind]! })
          });
      }
    );
    return close;
  };
  it('rejects when createImageBitmap or 2D canvas context is unavailable', async () => {
    vi.stubGlobal('createImageBitmap', undefined);
    await expect(readPicture(new Blob(['tile']))).rejects.toThrow('No decoder');
    const close = stubPicture(null);
    await expect(readPicture(new Blob(['tile']))).rejects.toThrow('No canvas');
    expect(close).toHaveBeenCalledOnce();
  });
  it.each([
    [256, TILE, 255, 3],
    [TILE, 256, 255, 3],
    [TILE, TILE, 0, 3],
    [TILE, TILE, 128, 3],
    [TILE, TILE, 254, 3],
    [TILE, TILE, 0, TILE * TILE * 4 - 1],
    [TILE, TILE, 128, TILE * TILE * 4 - 1],
    [TILE, TILE, 254, TILE * TILE * 4 - 1]
  ] as const)('rejects %i×%i pictures (alpha %i at %i) and closes the bitmap', async (width, height, alpha, index) => {
    const close = stubPicture({ bad: flatRgba(100, alpha, index) }, width, height);
    expect(await readPicture(new Blob(['bad']))).toBeNull();
    expect(close).toHaveBeenCalledOnce();
  });
  it('reads byte-identical land, negative basin, and ocean heights with and without OffscreenCanvas', async () => {
    const data = flatRgba(100);
    data.set([134, 244, 0, 255, 127, 170, 0, 255, 100, 0, 0, 255, 128, 0, 0, 255], 0);
    const close = stubPicture({ ok: data });
    const withOffscreen = await readPicture(new Blob(['ok']));
    expect(withOffscreen?.slice(0, 4)).toEqual(new Int16Array([1780, -86, 0, 0]));
    const docCanvas = {
      width: 0,
      height: 0,
      getContext: () => withProbe({ drawImage() {}, getImageData: () => ({ data }) })
    };
    vi.stubGlobal('OffscreenCanvas', undefined);
    vi.stubGlobal('document', { createElement: () => docCanvas });
    const withoutOffscreen = await readPicture(new Blob(['ok']));
    expect([docCanvas.width, docCanvas.height]).toEqual([TILE, TILE]);
    expect(withoutOffscreen).toEqual(withOffscreen);
    expect(close).toHaveBeenCalledTimes(2);
  });
  it('turns a single non-opaque tile into a gap via real readPicture, recovers on retry, and keeps sea fallback', async () => {
    const [east] = tilesFor(around(800), 150).tiles.at(-1)!;
    let corrupt = true;
    const close = stubPicture({ bad: flatRgba(1200, 128), sea: flatRgba(0), land: flatRgba(1200) });
    const requests = new RequestCache();
    const ground = createGround(
      requests,
      (z, x, y) => `${z}/${x}/${y}`,
      readPicture,
      async url => new Response(corrupt && String(url).split('/')[1] === String(east) ? 'bad' : 'land')
    );
    const ask = () => ground(around(800), 150);
    ask();
    await until(() => expect(ask()).toMatchObject({ state: 'ready', rest: blank('failed') }));
    expect([valueOf(ask())?.at(at[0] - 790, at[1]), valueOf(ask())?.at(at[0] + 790, at[1])]).toEqual([1200, null]);
    corrupt = false;
    requests.retry();
    await until(() => expect(ask()).toEqual(ready(valueOf(ask()))));
    expect(valueOf(ask())?.at(at[0] + 790, at[1])).toBe(1200);
    expect(close).toHaveBeenCalled();

    const sea = createGround(
      new RequestCache(),
      (z, x, y) => `${z}/${x}/${y}`,
      readPicture,
      async url =>
        Number(String(url).split('/')[0]) > 3
          ? new Response(null, { status: 404, headers: { 'content-length': '0' } })
          : new Response('sea')
    );
    await until(() => expect(valueOf(sea(around(20), 100))?.at(...at)).toBe(0));
  });
});
