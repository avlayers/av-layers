import { expect, it } from 'vitest';
import { deviceAnswered, DEVICE_HEADER, noteDiscovery } from './discovery';
import { meteredNetwork } from './network';

const nav = (connection: object) => ({ connection }) as unknown as Navigator;

it('waits for the pilot on a constrained or cellular link only', () => {
  expect(meteredNetwork(nav({ type: 'cellular' }))).toBe(true);
  expect(meteredNetwork(nav({ saveData: true }))).toBe(true);
  expect(meteredNetwork(nav({ type: 'wifi', effectiveType: '4g' }))).toBe(false);
  expect(meteredNetwork(nav({}))).toBe(false);
});

it('notes whether the API or the device answered forecast discovery, and nothing else', () => {
  const device = new Response('{}', { headers: { [DEVICE_HEADER]: '1' } });
  noteDiscovery('https://api.test/v1/models/gfs/latest?expand=manifest', device);
  expect(deviceAnswered).toBe(true);
  noteDiscovery('https://api.test/v1/models/gfs/runs/b/data/f/fine/1', new Response('x'));
  expect(deviceAnswered).toBe(true);
  noteDiscovery('https://api.test/v1/catalog', new Response('{}'));
  expect(deviceAnswered).toBe(false);
});
