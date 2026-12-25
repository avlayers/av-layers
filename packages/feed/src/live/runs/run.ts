/** A run of a model, and the order of several runs for a moment. */
import { lateRun, type PinnedBuild } from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import type { Clock } from '../../clock.ts';
import type { Run } from '../../feed.ts';
import { momentIn, type Moment } from '../frames.ts';

export interface LiveRun extends Run {
  readonly build: PinnedBuild;
  readonly id: ModelId;
  readonly isStored: boolean;
}
export function runFrom(build: PinnedBuild, now: () => number): LiveRun {
  const { manifest } = build;
  const { model } = manifest;
  const option = MODEL_OPTIONS.find(({ modelId }) => modelId === model);
  const shown = renderedFrames(manifest);
  return {
    id: model,
    model,
    name: option?.label ?? model.toUpperCase(),
    gridKm: (option?.nominalDxMeters ?? 25_000) / 1000,
    cycle: Date.parse(manifest.cycle),
    mapEnd: Date.parse(shown.at(-1)?.validTime ?? manifest.cycle),
    end: Date.parse(manifest.frames.at(-1)?.validTime ?? manifest.cycle),
    isStored: build.fromDevice === true,
    /* a run can become outdated while the app is open */
    get late() {
      return lateRun(model, manifest.cycle, now());
    },
    build
  };
}

/** A run has a whole day if it reaches this hour. */
const AFTERNOON = 14;
interface RunAtMoment {
  readonly run: LiveRun;
  readonly moment: Moment;
}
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
