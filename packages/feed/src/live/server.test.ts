/** The cache of requests and the queue of the client together: a wide map needs more tiles at once than the client takes. */
import { expect, it, vi } from 'vitest';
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
  const tile = () => client.launchTile(build, 3, 5, new AbortController().signal);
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
