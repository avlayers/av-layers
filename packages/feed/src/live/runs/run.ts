/** A run of a model, and the order of several runs for a moment. */
import { lateRun, runCycle, type PinnedBuild } from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import { midnightOf, type Clock } from '../../clock.ts';
import type { Run } from '../../feed.ts';
import { blank, lackOf, type Blank, type Reading } from '../../reading.ts';
import { momentIn, type Moment } from '../frames.ts';

/** Grid of a model that is not in the list, m. */
const UNLISTED_GRID = 28_000;
export interface LiveRun extends Run {
  readonly build: PinnedBuild;
  readonly id: ModelId;
  readonly isStored: boolean;
  readonly isBehind: boolean;
  readonly isWithdrawn: () => boolean;
}
/** Size of a grid cell, km: in steps of 0.5 below 5 km, whole above it. */
const gridOf = (metres: number): number => (metres < 5000 ? Math.round(metres / 500) / 2 : Math.round(metres / 1000));
export function runFrom(build: PinnedBuild, now: () => number, isWithdrawn = () => false, isBehind = false): LiveRun {
  const { manifest } = build;
  const { model } = manifest;
  const option = MODEL_OPTIONS.find(({ modelId }) => modelId === model);
  return {
    id: model,
    buildId: manifest.buildId,
    model,
    name: option?.label ?? model.toUpperCase(),
    gridKm: gridOf(option?.nominalDxMeters ?? UNLISTED_GRID),
    cycle: Date.parse(manifest.cycle),
    forced: Date.parse(runCycle(manifest)),
    start: Date.parse(manifest.frames[0]?.validTime ?? manifest.cycle),
    end: Date.parse(manifest.frames.at(-1)?.validTime ?? manifest.cycle),
    mapUntil: Date.parse(renderedFrames(manifest).at(-1)?.validTime ?? manifest.cycle),
    isStored: build.fromDevice === true,
    isBehind,
    isWithdrawn,
    /* a run can become outdated while the app is open */
    get late() {
      return lateRun(model, manifest.cycle, now());
    },
    build
  };
}

/** A run has a whole day if it reaches this hour. */
const AFTERNOON = 14;
export interface RunAtMoment {
  readonly run: LiveRun;
  readonly moment: Moment;
}
/** Key of a run and its frames. The phone can lack parts of the same run, so its answers are not used for those of the server. */
export const nameOf = ({ run: { build, isStored }, moment: { now, next } }: RunAtMoment): string =>
  [build.manifest.buildId, isStored ? 'stored' : '', now.id, next.id].join('|');
/** The runs in the order of their use on the day of a moment: those with the whole day come before those that end within it. */
export function inOrder(chain: readonly LiveRun[], ms: number, clock: Clock): readonly LiveRun[] {
  const afternoon = clock.ms(midnightOf(clock, ms) + AFTERNOON);
  const isWhole = ({ end }: LiveRun): boolean => end >= afternoon;
  return [...chain.filter(isWhole), ...chain.filter(run => !isWhole(run))];
}
/** The answer where no run of a chain serves a moment: the state of a later run that may serve it (loading, or failed), else `none`. */
export const beyondRuns = (chain: Reading<readonly LiveRun[]>, none: Blank = blank('outside')): Reading<never> =>
  lackOf(chain) ?? none;
/** The runs that have a moment. */
export const runsWith = (chain: readonly LiveRun[], ms: number, clock: Clock): readonly RunAtMoment[] =>
  inOrder(chain, ms, clock).flatMap(run => {
    const moment = momentIn(run.build, ms);
    return moment ? [{ run, moment }] : [];
  });
