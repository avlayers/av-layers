/** The service worker of v1 also answers v2. Its answers from the phone do not count as a connection. */
import { expect, it, vi } from 'vitest';
import { connectNetwork, isNoResponse } from '../../../../packages/feed/src/live/network.ts';
import { DEVICE_HEADER, deviceMiss } from '../../../preview/src/platform/discovery';

const API = 'https://api.test';
const TILE = `${API}/v1/models/gfs/runs/b/data/f001/wind/3`;
it('knows what the phone has, and what neither the phone nor the server has', async () => {
  const fetchImpl = vi.fn(async () => deviceMiss());
  const network = connectNetwork({ fetchImpl, api: API, onChange: vi.fn() });
  expect(isNoResponse(await network.fetch(`${API}/v1/catalog`).catch((error: unknown) => error))).toBe(true);
  for (let i = 0; i < 2; i++) expect((await network.fetch(TILE)).status).toBe(404);
  expect([network.isOnline(), network.missedTiles()]).toEqual([false, 2]);

  fetchImpl.mockResolvedValue(new Response('x', { headers: { [DEVICE_HEADER]: '1' } }));
  await network.fetch(TILE);
  expect(network.isOnline()).toBe(false);
  fetchImpl.mockResolvedValue(new Response('x'));
  await network.fetch(TILE);
  expect(network.isOnline()).toBe(true);
});
