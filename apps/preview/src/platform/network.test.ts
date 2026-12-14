import { expect, it, vi } from 'vitest';
import { deviceAnswered, DEVICE_HEADER, discoveryFetch } from './discovery';
import { deviceAnswered as deviceAnsweredSignal, meteredNetwork } from './network';

const nav = (connection: object) => ({ connection }) as unknown as Navigator;

it('waits for the pilot on a constrained or cellular link only', () => {
  expect(meteredNetwork(nav({ type: 'cellular' }))).toBe(true);
  expect(meteredNetwork(nav({ saveData: true }))).toBe(true);
  expect(meteredNetwork(nav({ type: 'wifi', effectiveType: '4g' }))).toBe(false);
  expect(meteredNetwork(nav({}))).toBe(false);
});

it('notes whether the API or the device answered forecast discovery, and nothing else', async () => {
  const answer = (device: boolean) => vi.stubGlobal('fetch', async () => new Response('{}', { headers: device ? { [DEVICE_HEADER]: '1' } : {} }));
  answer(true);
  await discoveryFetch('https://api.test/v1/models/gfs/latest?expand=manifest');
  expect(deviceAnswered).toBe(true);
  expect(deviceAnsweredSignal.value).toBe(true);
  answer(false);
  await discoveryFetch('https://api.test/v1/models/gfs/runs/b/data/f/fine/1');
  expect(deviceAnswered).toBe(true);
  expect(deviceAnsweredSignal.value).toBe(true);
  await discoveryFetch('https://api.test/v1/catalog');
  expect(deviceAnswered).toBe(false);
  expect(deviceAnsweredSignal.value).toBe(false);
  vi.unstubAllGlobals();
});
