/** v1 and v2 agree on which run is newer, its grid size, and its shown time and age. */
import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { expect, it } from 'vitest';
import { formatRunAge, lateRun, runCycle, type PinnedBuild } from '@av/client';
import { clockAt, ready, waitingFeed, type Week } from '@av/feed';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { isNewer } from '../../../../packages/feed/src/live/runs/newer.ts';
import { runFrom } from '../../../../packages/feed/src/live/runs/run.ts';
import { formatModelResolutionKm } from '../../../preview/src/features/controls/topbar-model';
import { laterBuild } from '../../../preview/src/features/forecast/run-update';
import { syncClock } from '../../src/core/clock.ts';
import { connect } from '../../src/core/feed.ts';
import { runText } from '../../src/core/forecast.ts';
import { reset } from '../../src/core/state.ts';
import { Signal } from '../../src/shell/Signal.tsx';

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
    const build = {
      manifest: { model: modelId, cycle: '2026-08-12T00:00Z', frames: [], source: {} }
    } as unknown as PinnedBuild;
    return [modelId, `${runFrom(build, () => 0).gridKm} km`];
  });
  expect(sizes).toEqual(MODEL_OPTIONS.map(({ modelId }) => [modelId, formatModelResolutionKm(modelId)]));
});
it('shows a nested run by its forcing cycle and age, matching @av/client', () => {
  const cases = [
    {
      model: 'wrf-va-1km',
      cycle: '2026-08-13T12:00:00.000Z',
      forcingCycle: '2026-08-13T06:00:00.000Z',
      now: Date.parse('2026-08-13T12:00:00.000Z')
    },
    {
      model: 'av-wrf',
      cycle: '2026-08-14T00:00:00.000Z',
      forcingCycle: '2026-08-13T18:00:00.000Z',
      now: Date.parse('2026-08-13T23:00:00.000Z')
    },
    {
      model: 'icon-eu',
      cycle: '2026-08-13T06:00:00.000Z',
      forcingCycle: undefined,
      now: Date.parse('2026-08-13T12:00:00.000Z')
    }
  ] as const;

  for (const { model, cycle, forcingCycle, now } of cases) {
    const build = {
      manifest: {
        model,
        buildId: `${model}-1`,
        cycle,
        frames: [],
        source: forcingCycle ? { forcingCycle } : {}
      }
    } as unknown as PinnedBuild;
    const run = runFrom(build, () => now);
    const expectedCycle = runCycle(build.manifest);
    const expectedAge = formatRunAge(expectedCycle, now);
    const [, expectedHour, expectedAgeText] = expectedAge.match(/^(\d\d)Z run · (.+) old$/)!;

    /* cycle stays on the run's own cycle for identity and lateRun */
    expect(run.cycle).toBe(Date.parse(cycle));
    expect(run.late).toBe(lateRun(model, cycle, now));

    /* v2 renders the forcing cycle time and age in UTC matching @av/client */
    const clock = clockAt('UTC', now);
    const week: Week = { at: () => null, run: () => run };
    reset();
    connect({
      ...waitingFeed(),
      online: false,
      clock: () => clock,
      launches: () => ready([]),
      runs: () => ready([run]),
      week: () => ready(week)
    });
    syncClock();
    expect(runText(run)).toBe(`${run.name} run ${expectedHour}:00`);
    const html = renderToString(h(Signal, {}));
    expect(html).toContain(`>${expectedAgeText}</button>`);
    expect(html).toContain(`aria-label="No signal. Forecast from ${expectedHour}:00. Retry"`);
  }
});
