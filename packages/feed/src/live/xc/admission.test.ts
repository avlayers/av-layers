import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deferred } from '~tests/client-fetch';
import { decodeValidatedXcTile } from '@av/client/xc-tile';
import { xcTileBytes } from '@av/client/xc-sample';
import { encodeXcTile, xcTileBounds } from '@av/contracts/xc-file';
import { buildOf, CYCLE, firstHours } from '../../../test/served.ts';
import { boxAround, createXcTestHarness, DEFAULT_XC_OPTS, makeXcTestTile } from '../../../test/xc.ts';
import { hasFailed, valueOf } from '../../reading.ts';
import { SETTLE_MS } from '../runs/reach.ts';

const build = buildOf({ model: 'icon-eu', id: 'eu', cycle: CYCLE, hours: firstHours(10) });
const t = Date.parse(build.manifest.frames[0]!.validTime);
const zoomed = boxAround(47, 10, 12);
const overview = makeXcTestTile(build, { detailTiles: [(16 << 8) | 11, (17 << 8) | 11] });
const charge = xcTileBytes(overview);
type Request = Parameters<typeof decodeValidatedXcTile>[2];

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());
/** Prefetch waits for the coverage checks of what it reads, which wait for the map to settle. */
async function prefetched(requests: { prefetch(under: (read: () => void) => void): Promise<boolean> }): Promise<void> {
  const done = requests.prefetch(repeat => repeat());
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  await done;
}

it('charges competing compressed details once each and recovers when space returns', async () => {
  const fetch = vi.fn((_options: unknown, _build: unknown, request: Request) => {
    const { z, x, y } = request;
    const tile = z ? makeXcTestTile(build, { z, x, y, bounds: xcTileBounds(z, x, y) }) : overview;
    return decodeValidatedXcTile(deflateRawSync(encodeXcTile(tile)), build.manifest, request);
  });
  const h = createXcTestHarness(fetch, { builds: [build], budgetBytes: 3 * charge });
  const other = h.budget.reserve('wind-cache', 2 * charge)!;
  const read = () => h.tiles(DEFAULT_XC_OPTS, t, zoomed, { model: null });
  await vi.waitFor(() => {
    read();
    expect(h.requests.held('xc-detail')).toHaveLength(2);
  });
  expect(valueOf(read())!.approximate).toBe(true);
  expect(hasFailed(read())).toBe(false);
  expect(h.budget.snapshot()['xc-tiles']).toBe(charge);
  expect(fetch).toHaveBeenCalledTimes(3);
  other.resize(charge);
  // A passive inspection or a refresh of the same run must not consume the newly available slot.
  h.requests.peek(read);
  await prefetched(h.requests);
  expect(h.requests.held('xc-detail')).toHaveLength(2);
  expect(fetch).toHaveBeenCalledTimes(3);
  await vi.waitFor(() => {
    read();
    expect(h.requests.held('xc-detail')).toHaveLength(2);
  });
  expect(h.budget.snapshot()['xc-tiles']).toBe(2 * charge);
  expect(valueOf(read())!.approximate).toBe(true);
  other.release();
  await vi.waitFor(() => expect(valueOf(read())!.approximate).toBe(false));
  expect(h.budget.used).toBe(3 * charge);
  h.requests.dispose();
  expect(h.budget.used).toBe(0);
});

it.each(['truncated', 'cancelled'])('releases a reservation after a %s compressed read', async cause => {
  const raw = encodeXcTile(overview);
  const bytes = deflateRawSync(cause === 'truncated' ? raw.slice(0, -1) : raw);
  let admitted = false;
  const fetch = vi.fn((_options: unknown, _build: unknown, request: Request) =>
    decodeValidatedXcTile(bytes, build.manifest, {
      ...request,
      reserve: size => {
        admitted = request.reserve!(size);
        if (cause === 'cancelled') queueMicrotask(() => h.requests.dispose());
        return admitted;
      }
    })
  );
  const h = createXcTestHarness(fetch, { builds: [build] });
  await h.settle(DEFAULT_XC_OPTS, t, zoomed);
  await vi.waitFor(() => {
    expect(admitted).toBe(true);
    expect(h.budget.used).toBe(0);
  });
  expect(fetch).toHaveBeenCalledOnce();
});

it.each(['pending', 'retained', 'stored', 'impossible', 'offline', 'same draw', 'peek', 'prefetch', 'overview'])(
  'keeps visible detail after a pan under pressure (%s)',
  async mode => {
    const started = deferred();
    const finish = deferred();
    const fetch = vi.fn(async (_options: unknown, _build: unknown, request: Request) => {
      const { z, x, y } = request;
      if (x === 17) await started.promise;
      const activeFrames = x === 17 && mode === 'impossible' ? [0, 1, 2, 3] : [0, 1, 2];
      const tile = z ? makeXcTestTile(build, { z, x, y, activeFrames, bounds: xcTileBounds(z, x, y) }) : overview;
      const decoded = await decodeValidatedXcTile(deflateRawSync(encodeXcTile(tile)), build.manifest, request);
      if (x === 16) {
        started.resolve();
        await finish.promise;
      }
      return decoded;
    });
    const h = createXcTestHarness(fetch, {
      builds: [{ ...build, fromDevice: mode === 'stored' }],
      online: mode !== 'stored',
      budgetBytes: 2 * charge
    });
    const west = boxAround(47, 5, 1);
    const east = boxAround(47, 16, 1);
    let view = zoomed;
    let approximate: boolean | undefined;
    const read = (box: typeof view) => valueOf(h.tiles(DEFAULT_XC_OPTS, t, box, { model: null }))?.approximate;
    const draw = () => {
      h.requests.beginDraw();
      approximate = read(view);
      if (mode === 'same draw' && view === east) read(west);
      if (mode === 'offline' && view === east) h.setOnline(false);
      h.requests.endDraw();
    };
    h.requests.subscribe(draw);
    draw();
    await vi.waitFor(() =>
      expect(h.requests.held('xc-detail').some(([, tile]) => typeof tile === 'number')).toBe(true)
    );
    if (mode !== 'pending') {
      finish.resolve();
      await vi.waitFor(() => expect(h.requests.held('xc-detail')).toHaveLength(2));
    }
    // A return to a known area starts no fresh coverage check that might trigger another draw.
    read(east);
    await vi.advanceTimersByTimeAsync(20);
    expect(approximate).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
    if (mode === 'peek' || mode === 'prefetch') {
      h.requests.beginDraw();
      if (mode === 'peek') h.requests.peek(() => read(east));
      else await prefetched(h.requests);
      h.requests.endDraw();
    } else {
      view = mode === 'overview' ? boxAround(47, 10, 80) : east;
      draw();
    }
    finish.resolve();
    if (mode === 'pending' || mode === 'retained' || mode === 'stored') {
      // Let only a feed notification redraw the map, as on a stationary screen.
      await vi.waitFor(() => expect(approximate).toBe(false));
      expect(fetch).toHaveBeenCalledTimes(4);
    } else {
      await vi.advanceTimersByTimeAsync(200);
      expect(h.requests.peek(() => read(west))).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(3);
    }
    expect(h.budget.used).toBe(h.budget.limit);
    h.requests.dispose();
    expect(h.budget.used).toBe(0);
  }
);

it.each(['online', 'stored offline', 'mixed sizes'])(
  'admits a new detail once when hidden tiles make room (%s)',
  async mode => {
    const full = makeXcTestTile(build, { detailTiles: [16, 17, 18].map(x => (x << 8) | 11) });
    const detail = (x: number) =>
      makeXcTestTile(build, {
        z: 5,
        x,
        y: 11,
        bounds: xcTileBounds(5, x, 11),
        columns: 64,
        rows: 64,
        activeFrames: x === 18 ? [0, 1, 2, 3, 4] : [0, 1, 2]
      });
    const fetch = vi.fn((_options: unknown, _build: unknown, request: Request) =>
      decodeValidatedXcTile(deflateRawSync(encodeXcTile(request.z ? detail(request.x) : full)), build.manifest, request)
    );
    // One small detail plus scheduler headroom. The larger one cannot fit even alone.
    const budgetBytes = xcTileBytes(full) + xcTileBytes(detail(16)) + 64 * 1024;
    const fromDevice = mode === 'stored offline';
    const h = createXcTestHarness(fetch, { builds: [{ ...build, fromDevice }], online: !fromDevice, budgetBytes });
    const west = boxAround(47, 5, 1);
    const middle = boxAround(47, 16, 1);
    const east = boxAround(47, 27, 1);
    let view = west;
    const read = (box: typeof west) => valueOf(h.tiles(DEFAULT_XC_OPTS, t, box, { model: null }))?.approximate;
    const draw = () => {
      h.requests.beginDraw();
      read(view);
      h.requests.endDraw();
    };
    h.requests.subscribe(draw);
    draw();
    const exact = (box: typeof west) => expect(h.requests.peek(() => read(box))).toBe(false);
    await vi.waitFor(() => exact(west));
    if (mode === 'mixed sizes') {
      view = boxAround(47, 16, 26);
      draw();
      await vi.waitFor(() => expect(h.requests.held('xc-detail')).toHaveLength(3));
      view = east;
      draw();
      await vi.advanceTimersByTimeAsync(200);
      exact(west);
      expect(fetch).toHaveBeenCalledTimes(4);
      // Both refusals are visible again. Only the smaller detail can replace the hidden one.
      view = boxAround(47, 22, 14);
    } else view = middle;
    draw();
    await vi.waitFor(() => exact(middle));
    await vi.advanceTimersByTimeAsync(200);
    view = west;
    draw();
    await vi.waitFor(() => exact(west));
    expect(fetch.mock.calls.map(([, , request]) => request.x)).toEqual(
      mode === 'mixed sizes' ? [0, 16, 17, 18, 17, 16] : [0, 16, 17, 16]
    );
    h.requests.dispose();
    expect(h.budget.used).toBe(0);
  }
);

it('stops redrawing when two views disagree on a skipped sibling under pressure', async () => {
  const full = makeXcTestTile(build, { detailTiles: [16, 17, 18, 19, 20, 21].map(x => (x << 8) | 11) });
  const detail = (x: number) =>
    makeXcTestTile(build, { z: 5, x, y: 11, bounds: xcTileBounds(5, x, 11), columns: 64, rows: 64 });
  const fetch = vi.fn(async (_options: unknown, _build: unknown, { x }: Request) => (x ? detail(x) : full));
  const h = createXcTestHarness(fetch, {
    builds: [build],
    budgetBytes: xcTileBytes(full) + xcTileBytes(detail(16)) / 2
  });
  const [left, , right] = boxAround(47, 33.75, 58);
  const [, top, , bottom] = boxAround(47, 33.75, 2);
  let includeNarrow = false;
  const draw = vi.fn(() => {
    h.requests.beginDraw();
    h.tiles(DEFAULT_XC_OPTS, t, [left, top, right, bottom], { model: null });
    if (includeNarrow) h.tiles(DEFAULT_XC_OPTS, t, boxAround(47, 16, 1), { model: null });
    h.requests.endDraw();
  });
  h.requests.subscribe(draw);
  draw();
  await vi.waitFor(() => expect(h.requests.held('xc-detail')).toHaveLength(6));
  expect(fetch).toHaveBeenCalledTimes(3);
  includeNarrow = true;
  draw();
  /* the narrow view's coverage check is asked once the views settle */
  await vi.advanceTimersByTimeAsync(400);
  expect(fetch).toHaveBeenCalledTimes(4);
  const settled = draw.mock.calls.length;
  await vi.advanceTimersByTimeAsync(200);
  expect(draw).toHaveBeenCalledTimes(settled);
  h.requests.dispose();
  expect(h.budget.used).toBe(0);
});
