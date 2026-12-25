/** Both apps agree on which run is newer, so neither goes back to one the other has left. */
import { expect, it } from 'vitest';
import type { PinnedBuild } from '@av/client';
import { isNewer } from '../../../../packages/feed/src/live/runs/newer.ts';
import { laterBuild } from '../../../preview/src/features/forecast/run-update';

const CYCLES = ['2026-12-24T18:00:00.000Z', '2026-12-25T00:00:00.000Z'];
const BUILDS = ['20261225T040000Z-a', '20261225T050000Z-b'];
const RUNS = CYCLES.flatMap(cycle =>
  BUILDS.flatMap(buildId =>
    [undefined, [BUILDS[0]!], [BUILDS[1]!]].map(rolledBackFrom => ({ cycle, buildId, rolledBackFrom }))
  )
);
const buildOf = ({ cycle, buildId, rolledBackFrom }: (typeof RUNS)[number]): PinnedBuild =>
  ({ manifest: { cycle, buildId }, rolledBackFrom }) as unknown as PinnedBuild;

it('has one order of runs', () => {
  const pairs = RUNS.flatMap(a => RUNS.map(b => [a, b] as const));
  expect(pairs.map(([a, b]) => isNewer(a, b))).toEqual(
    pairs.map(([a, b]) => laterBuild(buildOf(a), buildOf(b)) !== null)
  );
});
