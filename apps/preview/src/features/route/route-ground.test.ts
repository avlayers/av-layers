import { afterEach, describe, expect, it, vi } from 'vitest';
import { withProbe } from '~tests/terrain-canvas';
import { groundAlong, groundEnvelope, groundPixels, groundTile, releaseGround } from './route-ground';
import { cumulativeM, pointAlong } from '@av/client/route/model';
import { DEM_PACK_ZOOM, SEA_HEADER } from '@av/packs/sources';

/** Terrarium tiles flat at `fallbackM` except the pixels `spikes` names (`z/x/y px py` → m). */
function stubDecoder(spikes: Record<string, number>, fallbackM = 100, width = 512, height = 512, alpha = 255, alphaAt: 'last' | 'first' = 'last') {
  const close = vi.fn();
  vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => ({ key: await blob.text(), width, height, close })));
  vi.stubGlobal('OffscreenCanvas', class {
    private key = '';
    getContext() {
      return withProbe({
        drawImage: (bitmap: { key: string }) => { this.key = bitmap.key; },
        getImageData: () => {
          const data = new Uint8ClampedArray(512 * 512 * 4), put = (i: number, m: number) => { data[i * 4] = (m + 32768) >> 8; data[i * 4 + 1] = (m + 32768) & 255; data[i * 4 + 3] = 255; };
          for (let i = 0; i < 512 * 512; i++) put(i, fallbackM);
          for (const [at, m] of Object.entries(spikes)) {
            const [key, x, y] = at.split(' ');
            if (key === this.key) put(Number(y) * 512 + Number(x), m);
          }
          data[alphaAt === 'first' ? 3 : data.length - 1] = alpha;
          return { data };
        }
      });
    }
  });
  return close;
}

describe('groundPixels', () => {
  it('reads a long route at one zoom within the tile budget', () => {
    const route = [{ lat: -44.7, lon: 169.13 }, { lat: -44.25, lon: 169.8 }, { lat: -43.98, lon: 170.45 }, { lat: -44.55, lon: 170.2 }, { lat: -44.7, lon: 169.2 }];
    const along = cumulativeM(route), points = Array.from({ length: 200 }, (_, i) => pointAlong(route, along, along.at(-1)! * i / 199));
    const keys = new Set(groundPixels(points).map(p => p.key));
    expect(keys.size).toBeLessThanOrEqual(6);
    expect(new Set([...keys].map(key => key.split('/')[0]))).toEqual(new Set(['9']));
  });

  it('reads around a corner of tiles at the finest zoom, where few tiles would be too coarse', () => {
    const limit = { tiles: 2, coarsest: 8 }, zoomAt = (lat: number, lon: number) => {
      const box = [-0.05, 0.05].flatMap(dy => [-0.05, 0.05].map(dx => ({ lat: lat + dy, lon: lon + dx })));
      const keys = [...new Set(groundPixels(box, limit).map(p => p.key))];
      return [Number(keys[0]!.split('/')[0]), keys.length];
    };
    expect(zoomAt(46.05, 7.2)).toEqual([DEM_PACK_ZOOM, 2]);
    // The equator and the meridian of Greenwich part the tiles of every zoom.
    expect(zoomAt(0, 0)).toEqual([DEM_PACK_ZOOM, 4]);
  });

  it('never reads finer than a pack holds', () => {
    expect(groundPixels([{ lat: 46, lon: 7 }]).map(p => p.key.split('/')[0])).toEqual([String(DEM_PACK_ZOOM)]);
  });
});

describe('groundAlong', () => {
  afterEach(() => { releaseGround(); });

  it('follows stored sea responses only while each parent confirms water', async () => {
    const signal = new AbortController().signal;
    const tile = () => groundTile('10/529/365', signal);
    const missing = () => new Response(null, { status: 204, headers: { [SEA_HEADER]: '1' } });
    const fetchTile = vi.fn(async (url: string) => url.endsWith('/8/132/91.webp') ? new Response('coast') : missing());
    vi.stubGlobal('fetch', fetchTile);
    // A real coastal height outside the missing quarter has no bearing on that quarter.
    stubDecoder({ 'coast 510 510': 600 }, 0);
    expect((await tile())?.every(height => height === 0)).toBe(true);
    expect(fetchTile).toHaveBeenCalledTimes(3);
    releaseGround();
    stubDecoder({ 'coast 127 32': 100 }, 0);
    expect(await tile()).toBeNull();
    releaseGround();
    fetchTile.mockImplementation(async () => missing());
    expect(await tile()).toBeNull();
    releaseGround();
    fetchTile.mockClear().mockImplementation(async () => new Response(null, { status: 204 }));
    expect(await tile()).toBeNull();
    expect(fetchTile).toHaveBeenCalledOnce();
  });

  it('propagates NaN on HTTP 404 at Alpine coord (45.86, 6.2) instead of 0 m, and recovers on bounded retry', async () => {
    const alpine = [{ lat: 45.86, lon: 6.2 }];
    const pixel = groundPixels(alpine)[0]!;
    let calls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      calls += 1;
      const key = /\/(\d+)\/(\d+)\/(\d+)\.\w+/.exec(url)!.slice(1).join('/');
      return calls === 1 ? new Response(null, { status: 404 }) : new Response(key);
    });
    vi.stubGlobal('fetch', fetchMock);
    stubDecoder({ [`${pixel.key} ${pixel.x} ${pixel.y}`]: 1850 });
    const signal = new AbortController().signal;

    const first = Array.from(await groundAlong(alpine, signal));
    expect(Number.isNaN(first[0])).toBe(true);
    expect(first[0]).not.toBe(0);

    const recovered = Array.from(await groundAlong(alpine, signal));
    expect(recovered).toEqual([1850]);
    // Third read uses the cached decoded tile.
    expect(Array.from(await groundAlong(alpine, signal))).toEqual([1850]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [256, 256, 255, 'last'],
    [513, 512, 255, 'last'],
    [512, 513, 255, 'last'],
    [512, 512, 0, 'first'],
    [512, 512, 128, 'first'],
    [512, 512, 254, 'first'],
    [512, 512, 0, 'last'],
    [512, 512, 128, 'last'],
    [512, 512, 254, 'last']
  ] as const)(
    'drops unsupported %i × %i terrain with alpha %i (%s pixel) and retries on the next read', async (width, height, alpha, alphaAt) => {
      const points = [{ lat: 46.547556, lon: 7.985444 }, { lat: 46.547556, lon: 7.985544 }];
      const signal = new AbortController().signal, along = cumulativeM(points);
      const fetchTile = vi.fn(async () => new Response('tile'));
      vi.stubGlobal('fetch', fetchTile);
      const close = stubDecoder({}, 1024, width, height, alpha, alphaAt);
      const envelope = await groundEnvelope(points, along, along, signal);
      expect(envelope.failed).toBe(true);
      for (const field of [envelope.high, envelope.low, envelope.mid, envelope.turnpoints]) expect(field.every(Number.isNaN)).toBe(true);
      expect(close).toHaveBeenCalledOnce();

      stubDecoder({}, 1024);
      expect(Array.from(await groundAlong(points, signal))).toEqual([1024, 1024]);
      expect(fetchTile).toHaveBeenCalledTimes(2);
    }
  );

  it('uses the document canvas on devices without OffscreenCanvas', async () => {
    const points = [{ lat: 45.86, lon: 6.2 }];
    vi.stubGlobal('fetch', vi.fn(async () => new Response('tile')));
    const close = stubDecoder({}, -77);
    const canvas = new OffscreenCanvas(0, 0);
    vi.stubGlobal('OffscreenCanvas', undefined);
    vi.stubGlobal('document', { createElement: () => canvas });
    expect((await groundAlong(points, new AbortController().signal))[0]).toBe(-77);
    expect([canvas.width, canvas.height]).toEqual([512, 512]);
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(['OffscreenCanvas', 'createImageBitmap'])('keeps ground unknown without %s and retries when the device recovers', async missing => {
    const points = [{ lat: 45.86, lon: 6.2 }];
    const signal = new AbortController().signal;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('tile')));
    const close = stubDecoder({});
    vi.stubGlobal(missing, undefined);
    expect((await groundAlong(points, signal))[0]).toBeNaN();
    expect(close).toHaveBeenCalledTimes(missing === 'OffscreenCanvas' ? 1 : 0);
    stubDecoder({}, 600);
    expect((await groundAlong(points, signal))[0]).toBe(600);
  });

  it('keeps valid 0 m sea-level land pixels as 0 m', async () => {
    const coastal = [{ lat: 52.37, lon: 4.89 }];
    const pixel = groundPixels(coastal)[0]!;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const key = /\/(\d+)\/(\d+)\/(\d+)\.\w+/.exec(url)!.slice(1).join('/');
      return new Response(key);
    }));
    stubDecoder({ [`${pixel.key} ${pixel.x} ${pixel.y}`]: 0 }, 50);

    const heights = Array.from(await groundAlong(coastal, new AbortController().signal));
    expect(heights).toEqual([0]);
  });

  it('bounds retries on persistently absent open-ocean 404 tiles without fabricating 0 m, and resets on releaseGround', async () => {
    const ocean = [{ lat: 30, lon: -40 }];
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const signal = new AbortController().signal;

    for (let i = 0; i < 5; i++) {
      const heights = Array.from(await groundAlong(ocean, signal));
      expect(Number.isNaN(heights[0])).toBe(true);
      expect(heights[0]).not.toBe(0);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);

    releaseGround();
    const afterRelease = Array.from(await groundAlong(ocean, signal));
    expect(Number.isNaN(afterRelease[0])).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps retrying transient 503 responses across edits', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const points = [{ lat: 46, lon: 7 }], signal = new AbortController().signal;

    for (let i = 0; i < 3; i++) expect(Array.from(await groundAlong(points, signal))).toEqual([NaN]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('groundEnvelope', () => {
  const serve = (spikes: Record<string, number>, failing = new Set<string>()) => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const key = /\/(\d+)\/(\d+)\/(\d+)\.\w+/.exec(url)!.slice(1).join('/');
      return failing.has(key) ? new Response(null, { status: 503 }) : new Response(key);
    }));
    stubDecoder(spikes);
  };
  const pixel = (lat: number, lon: number, zoom: number) => {
    const n = 2 ** zoom * 512, sin = Math.sin(lat * Math.PI / 180);
    const px = Math.floor((lon + 180) / 360 * n), py = Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n);
    return { key: `${zoom}/${Math.floor(px / 512)}/${Math.floor(py / 512)}`, px: px % 512, py: py % 512 };
  };
  const route = [{ lat: 46.1, lon: 7.0 }, { lat: 46.1, lon: 7.6 }], cumulative = cumulativeM(route);
  const groundAt = Array.from({ length: 20 }, (_, i) => cumulative[1]! * i / 19);
  const run = () => groundEnvelope(route, cumulative, groundAt, new AbortController().signal);
  afterEach(() => { releaseGround(); });

  it.each(['fetch', 'body', 'decode'] as const)('bounds a stalled %s and allows a healthy retry', async stage => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
    let reached!: () => void;
    const ready = new Promise<void>(resolve => { reached = resolve; });
    const stalled = () => { reached(); return new Promise<never>(() => {}); };
    const owners: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      owners.push(init.signal!);
      if (stage === 'fetch') return stalled();
      const response = new Response('tile');
      if (stage === 'body') response.blob = stalled;
      return response;
    }));
    if (stage === 'decode') vi.stubGlobal('createImageBitmap', stalled);
    const flight = run();
    await ready;
    expect(timeout).toHaveBeenCalledWith(3000);
    deadline.abort();
    const result = await flight;
    expect(result.failed).toBe(true);
    expect(result.high.every(Number.isNaN)).toBe(true);
    expect(owners.every(owner => owner.aborted)).toBe(true);
    serve({});
    expect((await run()).failed).toBe(false);
  });

  it('stops a superseded wait without aborting shared terrain', async () => {
    stubDecoder({});
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const owners: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      owners.push(init.signal!);
      await gate;
      return new Response('tile');
    }));
    const first = new AbortController(), old = groundEnvelope(route, cumulative, groundAt, first.signal);
    const count = owners.length;
    first.abort();
    const current = run();
    await expect(old).rejects.toMatchObject({ name: 'AbortError' });
    expect(owners).toHaveLength(count);
    expect(owners.some(owner => owner.aborted)).toBe(false);
    release();
    expect((await current).failed).toBe(false);
  });

  it('holds a crest one pixel wide between two entries, the highest and the lowest ground near each', async () => {
    // Halfway between entries 4 and 5: no entry's own point is on it.
    const at = pointAlong(route, cumulative, (groundAt[4]! + groundAt[5]!) / 2), crest = pixel(at.lat, at.lon, DEM_PACK_ZOOM);
    serve({ [`${crest.key} ${crest.px} ${crest.py}`]: 2400 });
    const { high, low, mid, turnpoints, failed } = await run();
    expect(failed).toBe(false);
    expect([high[4], high[5]]).toEqual([2400, 2400]);
    expect(Array.from(high).filter(m => m === 2400)).toHaveLength(2);
    expect(Array.from(low)).toEqual(Array(20).fill(100));
    expect(Array.from(mid)).toEqual(Array(20).fill(100));
    expect(Array.from(turnpoints)).toEqual([100, 100]);
  });

  it.each([100, 1160])('separates a %i m approach from a higher landing pixel', async m => {
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.895 }];
    const length = 99_500, along = [0, length];
    const at = Array.from({ length: 200 }, (_, i) => i * 500);
    const height = (atM: number) => {
      const p = pixel(0, pointAlong(points, along, atM).lon, DEM_PACK_ZOOM);
      return `${p.key} ${p.px} ${p.py}`;
    };
    serve({ [height(length - 145)]: m, [height(length)]: 1900 });
    const result = await groundEnvelope(points, along, at, new AbortController().signal);
    expect(result.turnpoints[1]).toBe(1900);
    const ridge = result.approach!.find(stretch => stretch.fromM <= length - 145 && stretch.toM >= length - 145)!;
    expect(ridge.m).toBe(m);
    expect(result.approach!.every(stretch => stretch.m !== 1900)).toBe(true);
    expect(result.approach![0]!.fromM).toBeCloseTo(length - 250, 6);
    expect(result.approach!.at(-1)!.toM).toBeLessThan(length);
  });

  it('gives every entry of a short route a height, and still catches a crest between two', async () => {
    // 2 km at z10 is about 40 pixels for 200 entries: most entries have no pixel step of their own.
    const short = [{ lat: 45.9, lon: 6.9 }, { lat: 45.9, lon: 6.9258 }], along = cumulativeM(short);
    const at = Array.from({ length: 200 }, (_, i) => along[1]! * i / 199);
    const top = pointAlong(short, along, along[1]! / 2), crest = pixel(top.lat, top.lon, DEM_PACK_ZOOM);
    serve({ [`${crest.key} ${crest.px} ${crest.py}`]: 1800 });
    const { high, low } = await groundEnvelope(short, along, at, new AbortController().signal);
    expect(Array.from(high).filter(Number.isNaN)).toHaveLength(0);
    expect(Array.from(low).filter(Number.isNaN)).toHaveLength(0);
    expect(high[99]).toBe(1800);
    expect(high[0]).toBe(100);
  });

  it('counts a pixel the line only clips at a corner', async () => {
    // In pixels of one z10 tile: from (0.4, 0.92) to (1.6, 1.12). The line clips pixel (0, 1) at x 0.88-1 while its
    // steps go from (0, 0) straight to (1, 1).
    const n = 2 ** DEM_PACK_ZOOM * 512, x0 = 548 * 512 + 100, y0 = 360 * 512 + 100;
    const geo = (x: number, y: number) => ({ lon: x / n * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI });
    const line = [geo(x0 + 0.4, y0 + 0.92), geo(x0 + 1.6, y0 + 1.12)], along = cumulativeM(line);
    serve({ [`${DEM_PACK_ZOOM}/548/360 100 101`]: 3000 });
    const { high } = await groundEnvelope(line, along, [0, along[1]! / 2, along[1]!], new AbortController().signal);
    expect(Array.from(high)).toEqual([100, 3000, 100]);
    const reverse = await groundEnvelope(line.reverse(), along, [0, along[1]!], new AbortController().signal);
    expect(reverse.approach!.map(stretch => stretch.m)).toContain(3000);
    expect(reverse.approach!.at(-1)!.toM).toBeLessThan(along[1]!);
  });

  /* World pixels at the pack zoom near Interlaken, clear of tile edges, and the degrees of a position in them. */
  const N = 2 ** DEM_PACK_ZOOM * 512, X0 = 548 * 512 + 100, Y0 = 360 * 512 + 100;
  const geo = (x: number, y: number) => ({ lon: x / N * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / N))) * 180 / Math.PI });
  const named = (px: number, py: number) => { const x = ((px % N) + N) % N; return `${DEM_PACK_ZOOM}/${Math.floor(x / 512)}/${Math.floor(py / 512)} ${x % 512} ${py % 512}`; };
  const even = (length: number, count: number) => Array.from({ length: count }, (_, i) => length * i / (count - 1));
  const read = (points: { lat: number; lon: number }[], count: number) => {
    const along = cumulativeM(points);
    return groundEnvelope(points, along, even(along.at(-1)!, count), new AbortController().signal);
  };
  /** The pixels a line has length in, from every grid edge on each leg in order: `[px, py, fromM, toM]`. */
  const crossings = (points: { lat: number; lon: number }[]) => {
    const along = cumulativeM(points);
    return points.slice(1).flatMap((end, leg) => {
      const a = points[leg]!, lon = end.lon + 360 * Math.round((a.lon - end.lon) / 360), span = along[leg + 1]! - along[leg]!;
      const at = (t: number) => { const lat = (a.lat + (end.lat - a.lat) * t) * Math.PI / 180; return [(a.lon + (lon - a.lon) * t + 180) / 360 * N, (1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2 * N] as const; };
      const [x0, y0] = at(0), [x1, y1] = at(1), edges = [0, 1];
      for (let x = Math.ceil(Math.min(x0, x1)); x <= Math.max(x0, x1); x++) edges.push((x - x0) / (x1 - x0));
      for (let y = Math.ceil(Math.min(y0, y1)); y <= Math.max(y0, y1); y++) edges.push((geo(0, y).lat - a.lat) / (end.lat - a.lat));
      edges.sort((p, q) => p - q);
      return edges.slice(1).flatMap((to, i) => {
        const from = edges[i]!, [x, y] = at((from + to) / 2);
        return to - from > 1e-10 ? [[Math.floor(x), Math.floor(y), along[leg]! + from * span, along[leg]! + to * span] as const] : [];
      });
    });
  };

  it.each([
    ['a short diagonal', [geo(X0 + 0.4, Y0 + 0.3), geo(X0 + 9.7, Y0 + 5.2)], 200],
    ['a long diagonal', [geo(X0 + 0.4, Y0 + 0.3), geo(X0 + 330.7, Y0 + 205.2)], 200],
    ['a shallow climb', [geo(X0 + 0.4, Y0 + 3.6), geo(X0 + 60.2, Y0 + 1.3)], 25],
    ['a triangle', [geo(X0 + 0.4, Y0 + 0.3), geo(X0 + 40.7, Y0 + 13.2), geo(X0 + 11.1, Y0 + 50.9), geo(X0 + 0.4, Y0 + 0.3)], 60],
    ['a line far north', [{ lat: 78.2, lon: 15.1 }, { lat: 78.31, lon: 15.93 }], 50],
    ['a line across ±180°', [{ lat: -16.5, lon: 179.93 }, { lat: -16.47, lon: -179.95 }], 50]
  ])('gives each entry only the pixels crossed within half a spacing, in both directions: %s', async (_, points, count) => {
    const cells = crossings(points), heights: Record<string, number> = {};
    const height = (px: number, py: number) => 200 + ((px * 7919 + py * 104_729) % 3001);
    for (const [px, py] of cells) for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) heights[named(px + dx, py + dy)] = height(((px + dx) % N + N) % N, py + dy);
    serve(heights);
    const length = cumulativeM(points).at(-1)!, step = length / (count - 1);
    const expected = even(length, count).map(at => cells.filter(cell => cell[2] <= at + step / 2 && cell[3] >= at - step / 2).map(([px, py]) => heights[named(px, py)]!));
    const there = await read(points, count), back = await read([...points].reverse(), count);
    for (const [high, low] of [[there.high, there.low], [back.high.toReversed(), back.low.toReversed()]] as const) {
      expect(Array.from(high)).toEqual(expected.map(ms => Math.max(...ms)));
      expect(Array.from(low)).toEqual(expected.map(ms => Math.min(...ms)));
    }
  });

  it('leaves out the diagonal neighbour the line never enters', async () => {
    // The line crosses x 1 at y 0.9: it clips pixel (1, 0) and never enters (0, 1).
    const line = [geo(X0 + 0.4, Y0 + 0.3), geo(X0 + 1.4, Y0 + 1.3)];
    serve({ [named(X0, Y0 + 1)]: 3000, [named(X0 + 1, Y0)]: 900 });
    for (const points of [line, line.toReversed()]) {
      expect(Math.max(...(await read(points, 3)).high)).toBe(900);
    }
    // The final half of the line starts in the first pixel and clips (1, 0) just before the landing pixel.
    expect((await read(line, 2)).approach!.map(stretch => stretch.m)).toEqual([100, 900]);
  });

  it.each([1, -1])('passes through a pixel corner without its two neighbours (%i)', async slope => {
    const corner = geo(X0 + 1, Y0 + 1), near = geo(X0 + 1.5, Y0 + 1.5), dLon = near.lon - corner.lon, dLat = (near.lat - corner.lat) * slope;
    const line = [{ lat: corner.lat - dLat, lon: corner.lon - dLon }, { lat: corner.lat + dLat, lon: corner.lon + dLon }];
    const beside = slope > 0 ? [named(X0 + 1, Y0), named(X0, Y0 + 1)] : [named(X0, Y0), named(X0 + 1, Y0 + 1)];
    serve(Object.fromEntries(beside.map(at => [at, 3000])));
    for (const points of [line, line.toReversed()]) expect(Array.from((await read(points, 4)).high)).toEqual([100, 100, 100, 100]);
  });

  it('passes through a corner well off the middle of a short leg', async () => {
    const line = [{ lat: 48.63514062628767, lon: 14.038166894680042 }, { lat: 48.60822942307276, lon: 14.04401075703071 }];
    serve({ [named(282_593, 180_889)]: 3000, [named(282_592, 180_890)]: 3000 });
    for (const points of [line, line.toReversed()]) expect(Math.max(...(await read(points, 40)).high)).toBe(100);
  });

  it('counts a line along a pixel edge in the pixel east or south of it', async () => {
    // The equator and the prime meridian are pixel edges with exact coordinates.
    const mid = N / 2;
    serve({ [named(mid + 2, mid)]: 700, [named(mid + 2, mid - 1)]: 3000, [named(mid, mid + 2)]: 800, [named(mid - 1, mid + 2)]: 3000 });
    const east = [{ lat: 0, lon: 0.0002 }, { lat: 0, lon: 0.0032 }], south = [{ lat: -0.0002, lon: 0 }, { lat: -0.0032, lon: 0 }];
    for (const [line, m] of [[east, 700], [south, 800]] as const) {
      for (const points of [line, line.toReversed()]) expect(Math.max(...(await read(points, 9)).high)).toBe(m);
    }
  });

  it('reads the same ground when a turnpoint is repeated', async () => {
    const [a, b, c] = [geo(X0 + 0.4, Y0 + 0.3), geo(X0 + 5.7, Y0 + 3.2), geo(X0 + 9.1, Y0 + 0.6)];
    serve({ [named(X0 + 3, Y0 + 1)]: 1500, [named(X0 + 8, Y0 + 1)]: 1200 });
    const once = await read([a, b, c], 40), twice = await read([a, a, b, b, c, c], 40);
    expect(twice.high).toEqual(once.high);
    expect(twice.approach).toEqual(once.approach);
  });

  it('keeps ground crossed after leaving the landing pixel and before returning to it', async () => {
    // Out of the landing pixel, over a peak and back, all in the final half-spacing.
    const goal = geo(X0 + 0.5, Y0 + 0.5), points = [goal, geo(X0 + 1.5, Y0 + 0.5), goal], length = cumulativeM(points).at(-1)!;
    serve({ [named(X0 + 1, Y0)]: 2000, [named(X0, Y0)]: 2500 });
    const { approach } = await read(points, 2);
    // The final half-spacing starts at the turnpoint, inside the peak; the line leaves it halfway home.
    expect(approach!.map(stretch => stretch.m)).toEqual([2000]);
    expect(approach![0]!.fromM).toBeCloseTo(length * 0.5, 6);
    expect(approach![0]!.toM).toBeCloseTo(length * 0.75, 6);
  });

  it.each([{ lat: NaN, lon: 7.1 }, { lat: 46.1, lon: Infinity }])('ends on the position %j, with its ground unknown', async bad => {
    const good = { lat: 46, lon: 7 };
    for (const [points, at] of [[[good, bad], 2], [[bad, good], 0]] as const) {
      stubDecoder({});
      vi.stubGlobal('fetch', vi.fn(async (url: string) => /\/\d+\/\d+\/\d+\.webp$/.test(url) ? new Response('tile') : new Response(null, { status: 404 })));
      const { failed, high } = await groundEnvelope(points, [0, 8000], [0, 4000, 8000], new AbortController().signal);
      expect(failed).toBe(true);
      expect(high[at]).toBeNaN();
    }
  });

  it('leaves the ground unknown where a tile failed, and says so', async () => {
    serve({}, new Set([pixel(46.1, 7.0, DEM_PACK_ZOOM).key]));
    const { high, low, failed } = await run();
    expect(failed).toBe(true);
    expect(Number.isNaN(high[0])).toBe(true);
    expect(Number.isNaN(low[0])).toBe(true);
  });

  it('reads a route of no length and one across ±180°', async () => {
    serve({});
    const still = await groundEnvelope([{ lat: 46, lon: 7 }, { lat: 46, lon: 7 }], [0, 0], [0, 0, 0], new AbortController().signal);
    expect(Array.from(still.high)).toEqual([100, 100, 100]);
    const dateline = [{ lat: -16.5, lon: 179.9 }, { lat: -16.5, lon: -179.9 }], along = cumulativeM(dateline);
    expect(along[1]).toBeLessThan(25_000);
    const crossed = await groundEnvelope(dateline, along, [0, along[1]! / 2, along[1]!], new AbortController().signal);
    expect(Array.from(crossed.high)).toEqual([100, 100, 100]);
  });

  it('propagates NaN and failed: true on HTTP 404 at Alpine coord (45.86, 6.2) without fabricating 0 m', async () => {
    const alpineRoute = [{ lat: 45.86, lon: 6.2 }, { lat: 45.87, lon: 6.22 }], along = cumulativeM(alpineRoute);
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await groundEnvelope(alpineRoute, along, [0, along[1]! / 2, along[1]!], new AbortController().signal);
    expect(result.failed).toBe(true);
    expect(Array.from(result.high).every(Number.isNaN)).toBe(true);
    expect(Array.from(result.low).every(Number.isNaN)).toBe(true);
    expect(Array.from(result.mid).every(Number.isNaN)).toBe(true);
    expect(Array.from(result.turnpoints).every(Number.isNaN)).toBe(true);
  });

  it('keeps valid 0 m sea-level land tiles working with failed: false', async () => {
    const seaLevel = [{ lat: 52.37, lon: 4.89 }, { lat: 52.371, lon: 4.891 }], along = cumulativeM(seaLevel);
    const p0 = pixel(seaLevel[0]!.lat, seaLevel[0]!.lon, DEM_PACK_ZOOM);
    const p1 = pixel(seaLevel[1]!.lat, seaLevel[1]!.lon, DEM_PACK_ZOOM);
    serve({ [`${p0.key} ${p0.px} ${p0.py}`]: 0, [`${p1.key} ${p1.px} ${p1.py}`]: 0 });
    const result = await groundEnvelope(seaLevel, along, [0, along[1]!], new AbortController().signal);
    expect(result.failed).toBe(false);
    expect(Array.from(result.turnpoints)).toEqual([0, 0]);
    expect(Array.from(result.mid)).toEqual([0, 0]);
  });

  it('preserves below-sea-level land basins while reading deep ocean bathymetry as 0 m', async () => {
    const basin = pixel(route[0]!.lat, route[0]!.lon, DEM_PACK_ZOOM), abyss = pixel(route[1]!.lat, route[1]!.lon, DEM_PACK_ZOOM);
    serve({ [`${basin.key} ${basin.px} ${basin.py}`]: -86, [`${abyss.key} ${abyss.px} ${abyss.py}`]: -2000 });
    const { low, turnpoints } = await run();
    expect(turnpoints[0]).toBe(-86);
    expect(low[0]).toBe(-86);
    expect(turnpoints[1]).toBe(0);
  });
});
