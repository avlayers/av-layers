/** A run of a model, and the order of several runs for a moment. */
import { lateRun, type PinnedBuild } from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import type { Clock } from '../../clock.ts';
import type { Run } from '../../feed.ts';
import { momentIn, type Moment } from '../frames.ts';

/** Grid of a model that is not in the list, m. */
const UNLISTED_GRID = 28_000;
export interface LiveRun extends Run {
  readonly build: PinnedBuild;
  readonly id: ModelId;
  readonly isStored: boolean;
  readonly isBehind: boolean;
}
/** Size of a grid cell, km: in steps of 0.5 below 5 km, whole above it. */
const gridOf = (metres: number): number => (metres < 5000 ? Math.round(metres / 500) / 2 : Math.round(metres / 1000));
export function runFrom(build: PinnedBuild, now: () => number, isBehind = false): LiveRun {
  const { manifest } = build;
  const { model } = manifest;
  const option = MODEL_OPTIONS.find(({ modelId }) => modelId === model);
  return {
    id: model,
    model,
    name: option?.label ?? model.toUpperCase(),
    gridKm: gridOf(option?.nominalDxMeters ?? UNLISTED_GRID),
    cycle: Date.parse(manifest.cycle),
    start: Date.parse(manifest.frames[0]?.validTime ?? manifest.cycle),
    end: Date.parse(manifest.frames.at(-1)?.validTime ?? manifest.cycle),
    mapUntil: Date.parse(renderedFrames(manifest).at(-1)?.validTime ?? manifest.cycle),
    isStored: build.fromDevice === true,
    isBehind,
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
/** The runs that have a moment. Those with the whole day come before those that end within it. */
export function runsWith(chain: readonly LiveRun[], ms: number, clock: Clock): readonly RunAtMoment[] {
  const midnight = Math.floor(clock.t(ms) / 24) * 24;
  const afternoon = clock.ms(midnight + AFTERNOON);
  const isWhole = ({ end }: LiveRun): boolean => end >= afternoon;
  return [...chain.filter(isWhole), ...chain.filter(run => !isWhole(run))].flatMap(run => {
    const moment = momentIn(run.build, ms);
    return moment ? [{ run, moment }] : [];
  });
}
