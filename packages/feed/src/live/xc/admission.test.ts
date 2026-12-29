import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deferred } from '~tests/client-fetch';
import { decodeValidatedXcTile } from '@av/client/xc';
import { xcTileBytes } from '@av/client/xc-sample';
import { encodeXcTile, xcTileBounds } from '@av/contracts/xc-file';
import { buildOf, CYCLE, firstHours } from '../../../test/served.ts';
import { boxAround, createXcTestHarness, DEFAULT_XC_OPTS, makeXcTestTile } from '../../../test/xc.ts';
import { hasFailed, valueOf } from '../../reading.ts';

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

it.each(['pending', 'retained', 'offline', 'same draw', 'peek', 'prefetch', 'overview'])(
  'keeps visible detail after a pan under pressure (%s)',
  async mode => {
    const started = deferred();
    const finish = deferred();
    const fetch = vi.fn(async (_options: unknown, _build: unknown, request: Request) => {
      const { z, x, y } = request;
      if (x === 17) await started.promise;
      const tile = z ? makeXcTestTile(build, { z, x, y, bounds: xcTileBounds(z, x, y) }) : overview;
      const decoded = await decodeValidatedXcTile(deflateRawSync(encodeXcTile(tile)), build.manifest, request);
      if (x === 16) {
        started.resolve();
        await finish.promise;
      }
      return decoded;
    });
    const h = createXcTestHarness(fetch, { builds: [build], budgetBytes: 2 * charge });
    const west = boxAround(47, 5, 1);
    const east = boxAround(47, 16, 1);
    let view = zoomed;
    let approximate: boolean | undefined;
    const read = (box: typeof view) => valueOf(h.tiles(DEFAULT_XC_OPTS, t, box, { model: null }))?.approximate;
    const draw = () => {
      h.requests.beginDraw();
      approximate = read(view);
      if (mode === 'same draw' && view === east) read(west);
      h.requests.endDraw();
    };
    h.requests.subscribe(draw);
    draw();
    await vi.waitFor(() => expect(h.requests.held('xc-detail').some(([, tile]) => tile === null)).toBe(true));
    if (mode !== 'pending') {
      finish.resolve();
      await vi.waitFor(() => expect(h.requests.held('xc-detail')).toHaveLength(2));
    }
    // A return to a known area starts no fresh coverage check that might trigger another draw.
    read(east);
    await vi.advanceTimersByTimeAsync(20);
    expect(approximate).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
    if (mode === 'offline') h.setOnline(false);
    if (mode === 'peek' || mode === 'prefetch') {
      h.requests.beginDraw();
      if (mode === 'peek') h.requests.peek(() => read(east));
      else await h.requests.prefetch(repeat => repeat());
      h.requests.endDraw();
    } else {
      view = mode === 'overview' ? boxAround(47, 10, 80) : east;
      draw();
    }
    finish.resolve();
    if (mode === 'pending' || mode === 'retained') {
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
