/** The cache of requests and the queue of the client together: a wide map needs more tiles at once than the client takes. */
import { expect, it, vi } from 'vitest';
import { fixturePointSample, fixtureProfileBuild, fixtureProfileResponse } from '~tests/client-point-fixture';
import { ForecastCapacityError, pointSelection } from '@av/client';
import { SITE_TILES } from '@av/client/site-version';
import { LAUNCH_TILE_BYTES } from '@av/contracts/launch-file';
import { buildOf, CYCLE } from '../../test/served.ts';
import { until } from '../../test/until.ts';
import type { Reading } from '../reading.ts';
import { RequestCache } from './requests.ts';
import { connectServer, ForecastClient } from './server.ts';

const API = 'https://api.test';
it('distinguishes a pending launch file from a missing tile and rejects an oversized one', async () => {
  const cancel = vi.fn();
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ title: 'launches-not-ready' }, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ title: 'no-launches' }, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ title: 'not-found' }, { status: 404 }))
    .mockResolvedValueOnce(
      new Response(new ReadableStream({ cancel }), {
        headers: { 'content-length': String(LAUNCH_TILE_BYTES + 1) }
      })
    );
  const client = new ForecastClient({ baseUrl: API, fetchImpl });
  const build = buildOf({ model: 'gfs', id: 'a/b', cycle: CYCLE, hours: [1] });
  const tile = () => client.launchTile(build, 3, 5, new AbortController().signal, { priority: 'foreground' });
  expect(await tile()).toBeUndefined();
  expect(await tile()).toBeNull();
  expect(await tile()).toBeNull();
  expect(fetchImpl).toHaveBeenCalledWith(
    'https://api.test/v1/models/gfs/runs/a%2Fb/launches/8/3/5',
    expect.objectContaining({ priority: 'high', headers: { accept: 'application/octet-stream' } })
  );
  await expect(tile()).rejects.toThrow('Response exceeds byte budget');
  expect(cancel).toHaveBeenCalledOnce();
});

const BUILD = fixtureProfileBuild({ frameHours: [1, 2] });
const NOW = Date.parse(BUILD.manifest.createdAt);
function launchResponse() {
  const { model, buildId, frames } = BUILD.manifest;
  const frame = frames[0]!.id;
  const { profile, sample } = pointSelection(BUILD, true);
  const query = (layers: readonly string[]) => `${API}?lat=-44.8&lon=168&frame=${frame}&layers=${layers.join(',')}`;
  const cell = fixtureProfileResponse(BUILD, query(profile!.layers)).frames[0]!;
  const site = fixturePointSample(BUILD, query(sample.layers)).frames[0]!;
  const point = { ...cell, layers: { ...cell.layers, ...site.layers } };
  return { model, buildId, sites: SITE_TILES.version, frame, pge: 1, rows: [{ lat: -44.8, lon: 168, point }] };
}
it('validates the full launch tile against the pinned frame, site catalogue and sample layers', async () => {
  const tile = launchResponse();
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(tile));
  let now = NOW;
  const client = new ForecastClient({ baseUrl: API, fetchImpl, now: () => now });
  const load = () =>
    client.launchHours(BUILD, tile.frame, 247, 163, new AbortController().signal, { priority: 'background' });
  expect(await load()).toEqual(tile.rows);
  expect(fetchImpl).toHaveBeenCalledWith(
    `${API}/v1/models/gfs/runs/${tile.buildId}/launch-hours/${tile.sites}/${tile.frame}/247/163`,
    expect.objectContaining({ priority: 'low' })
  );
  const { point } = tile.rows[0]!;
  const changed = (changes: unknown) => ({ ...tile, rows: [{ ...tile.rows[0], point: changes }] });
  for (const stale of [
    { ...tile, sites: 'prior' },
    { ...tile, buildId: 'other' },
    { ...tile, model: 'icon-eu' },
    { ...tile, frame: 'f002' },
    changed({ ...point, id: 'f002' }),
    changed({ ...point, intervalStart: point.validTime }),
    changed({ ...point, layers: { ...point.layers, 'usable-lift-msl': undefined } }),
    changed({ ...point, layers: { ...point.layers, 'wind-10m-u': { ...point.layers['wind-10m-u'], support: 1 } } }),
    changed({
      ...point,
      layers: { ...point.layers, 'precip-rate': { ...point.layers['precip-rate'], interpolated: true } }
    }),
    changed({ ...point, profile: { ...point.profile, levels: [] } }),
    { ...tile, pge: 2 }
  ]) {
    fetchImpl.mockResolvedValueOnce(Response.json(stale));
    expect(await load()).toBeNull();
  }
  const before = fetchImpl.mock.calls.length;
  now = BUILD.expiresAtMs;
  expect(await load()).toBeNull();
  expect(fetchImpl).toHaveBeenCalledTimes(before);
});

it('gives a stalled optional tile a short deadline and preserves cancellation', async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  try {
    const fetchImpl = vi.fn<typeof fetch>(() => new Promise(() => {}));
    const client = new ForecastClient({ baseUrl: API, fetchImpl, now: () => NOW });
    const load = (signal: AbortSignal) =>
      client.launchHours(BUILD, 'f001', 247, 163, signal, { priority: 'foreground' });
    const owner = new AbortController();
    const first = load(owner.signal);
    const second = load(new AbortController().signal);
    owner.abort();
    await expect(first).rejects.toBe(owner.signal.reason);
    expect(timeout).toHaveBeenCalledWith(1500);
    deadline.abort(new DOMException('Timed out', 'TimeoutError'));
    expect(await second).toBeNull();
  } finally {
    timeout.mockRestore();
  }
});

it('yields to point reads when the shared queue refuses an optional tile', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new ForecastCapacityError('queue-full', 'Full'));
  const client = new ForecastClient({ baseUrl: API, fetchImpl, now: () => NOW });
  expect(
    await client.launchHours(BUILD, 'f001', 247, 163, new AbortController().signal, { priority: 'foreground' })
  ).toBeNull();
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it('keeps other tiles and hours available during partial publication', async () => {
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ title: 'launches-not-ready' }, { status: 404 }))
    .mockResolvedValueOnce(Response.json(launchResponse()));
  const client = new ForecastClient({ baseUrl: API, fetchImpl, now: () => NOW });
  const load = (x: number, frame: string) =>
    client.launchHours(BUILD, frame, x, 163, new AbortController().signal, { priority: 'foreground' });
  expect(await load(248, 'f002')).toBeNull();
  expect(await load(247, 'f001')).toEqual(launchResponse().rows);
});

it('checks an unsupported route once a minute and caches a missing tile across hours', async () => {
  let now = NOW;
  const missing = (title: string) => Response.json({ title }, { status: 404 });
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(missing('not-found'))
    .mockResolvedValueOnce(missing('no-launches'))
    .mockResolvedValueOnce(Response.json(launchResponse()));
  const client = new ForecastClient({ baseUrl: API, fetchImpl, now: () => now });
  const load = (x: number, frame = 'f001') =>
    client.launchHours(BUILD, frame, x, 163, new AbortController().signal, { priority: 'foreground' });
  expect(await load(247)).toBeNull();
  expect(await load(248, 'f002')).toBeNull();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  now += 60_000;
  expect(await load(248)).toBeNull();
  expect(await load(248, 'f002')).toBeNull();
  expect(await load(247)).toEqual(launchResponse().rows);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});

it('allows a mobile comparison only with room for both neighbours and the foreground', () => {
  const server = connectServer({ baseUrl: API, now: Date.now, memory: 2, fetchImpl: vi.fn() });
  const { budget, cache } = server.tiles;
  const wide = 4 * 1024 * 1024;
  const used = budget.reserve('map', budget.limit - 3 * wide)!;
  expect(server.canCompare).toBe(true);
  expect(used.resize(used.bytes + 1)).toBe(true);
  expect(server.canCompare).toBe(false);
  expect(server.canPrime).toBe(false);
  used.release();
  const large = cache.take('large', wide + 1, Infinity);
  expect(server.canCompare).toBe(false);
  expect(server.canPrime).toBe(true);
  cache.release(large);
  server.dispose();
});

const PARTS = 60;
it.each(['foreground', 'background'] as const)(
  'loads all parts of the map at %s priority without failures',
  async priority => {
    const requests = new RequestCache();
    const priorities = new Set<string | undefined>();
    const { tiles } = connectServer({
      ...{ baseUrl: API, now: Date.now, memory: 4 },
      fetchImpl: async (_, init) => {
        priorities.add(init?.priority);
        await new Promise(done => setTimeout(done, 5));
        return new Response(new Uint8Array(8));
      }
    });
    const load = async (part: number, signal: AbortSignal): Promise<number> => {
      /* The terrain of a visible wind uses the same priority as the wind. */
      const sent = [0, 1, 2].map(tile =>
        tiles.request({
          ...{ url: `${API}/${part}/${tile}`, kind: 'wind', priority },
          ...{ maxResponseBytes: 1024, init: { signal } }
        })
      );
      const answers = await Promise.all(sent.map(({ response }) => response));
      return (await Promise.all(answers.map(answer => answer.arrayBuffer()))).length;
    };
    const seen = new Set<Reading<number>['state']>();
    await until(() => {
      requests.beginDraw();
      const parts = Array.from({ length: PARTS }, (_, i) =>
        requests.read('part', String(i), signal => load(i, signal), { max: PARTS })
      );
      requests.endDraw();
      for (const { state } of parts) seen.add(state);
      expect(parts.filter(({ state }) => state === 'ready')).toHaveLength(PARTS);
    });
    expect([...priorities]).toEqual([priority === 'foreground' ? 'high' : 'low']);
    expect([...seen]).toEqual(['loading', 'ready']);
  }
);
