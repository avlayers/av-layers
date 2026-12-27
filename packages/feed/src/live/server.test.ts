/** The cache of requests and the queue of the client together: a wide map needs more tiles at once than the client takes. */
import { expect, it } from 'vitest';
import { until } from '../../test/until.ts';
import type { Reading } from '../reading.ts';
import { RequestCache } from './requests.ts';
import { connectServer } from './server.ts';

const API = 'https://api.test';
const PARTS = 60;
it('loads all parts of the map in the end, and none counts as failed in the meantime', async () => {
  const requests = new RequestCache();
  const { tiles } = connectServer({
    ...{ baseUrl: API, now: Date.now, memory: 4 },
    fetchImpl: async () => {
      await new Promise(done => setTimeout(done, 5));
      return new Response(new Uint8Array(8));
    }
  });
  const load = async (part: number, signal: AbortSignal): Promise<number> => {
    /* the client asks for the ground of the winds in the background */
    const sent = (['foreground', 'foreground', 'background'] as const).map((priority, tile) =>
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
  expect([...seen]).toEqual(['loading', 'ready']);
});
