import { expect, it, vi } from 'vitest';
import { until } from '../../test/until.ts';
import { valueOf } from '../reading.ts';
import { sectionBetween } from './cut.ts';
import { RequestCache } from './requests.ts';

const [FROM, TO] = [[195_900, 129_000] as const, [196_100, 129_000] as const];
const HOUR = 3_600_000;
const fetchTransect = vi.fn();
vi.mock('@av/client/transect', () => ({ fetchTransect: (...how: unknown[]) => fetchTransect(...how) as unknown }));

function cut(gridKm: number) {
  const run = { gridKm, end: 10 * HOUR, model: 'arome', build: {} };
  const options = {
    requests: new RequestCache(),
    runs: { chain: () => ({ state: 'ready', value: [run] }) },
    maps: { frameAt: () => ({ state: 'ready', value: { moment: { now: { id: 'f012' } }, name: 'noon' } }) },
    server: {}
  } as unknown as Parameters<typeof sectionBetween>[0];
  return (from = FROM, to = TO) => sectionBetween(options, from, to, HOUR, { model: null });
}

it('has the air of every column from the ground up', async () => {
  fetchTransect.mockResolvedValue({
    columns: [
      { distanceM: 0, terrainM: 600, z: [3000, null, 900], w: [1.5, 9, -0.5], uAlong: [20, 9, 5], rh: [40, 9, 70] }
    ]
  });
  const read = cut(1.3);
  const columns = await until(() => valueOf(read()) ?? Promise.reject(new Error('loading')));
  expect(columns).toEqual([
    { metres: 0, ground: 600, z: [900, 3000], rise: [-0.5, 1.5], along: [5, 20], humidity: [70, 40] }
  ]);
});
it('needs a fine grid and a line of at least 1 km', () => {
  const near = [FROM[0] + 5, FROM[1]] as const;
  expect([cut(7)().state, cut(1.3)(FROM, near as unknown as typeof TO).state]).toEqual(['blank', 'blank']);
});
