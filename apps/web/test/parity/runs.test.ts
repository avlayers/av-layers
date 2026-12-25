/** v1 and v2 agree on which run is newer. */
import { expect, it } from 'vitest';
import type { PinnedBuild } from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { isNewer } from '../../../../packages/feed/src/live/runs/newer.ts';
import { runFrom } from '../../../../packages/feed/src/live/runs/run.ts';
import { formatModelResolutionKm } from '../../../preview/src/features/controls/topbar-model';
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

it('has the same order of runs', () => {
  const pairs = RUNS.flatMap(a => RUNS.map(b => [a, b] as const));
  expect(pairs.map(([a, b]) => isNewer(a, b))).toEqual(
    pairs.map(([a, b]) => laterBuild(buildOf(a), buildOf(b)) !== null)
  );
});
it('has the same grid sizes', () => {
  const sizes = MODEL_OPTIONS.map(({ modelId }) => {
    const build = { manifest: { model: modelId, cycle: '2026-08-12T00:00Z', frames: [] } } as unknown as PinnedBuild;
    return [modelId, `${runFrom(build, () => 0).gridKm} km`];
  });
  expect(sizes).toEqual(MODEL_OPTIONS.map(({ modelId }) => [modelId, formatModelResolutionKm(modelId)]));
});
