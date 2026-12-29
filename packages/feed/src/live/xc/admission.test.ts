import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
