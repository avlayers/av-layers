/** One run of a model, and the order in which several of them speak for a moment. */
import { lateRun, type PinnedBuild } from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import type { Clock } from '../../clock.ts';
import type { Run } from '../../feed.ts';
import { momentIn, type Moment } from '../frames.ts';

export interface LiveRun extends Run {
  readonly build: PinnedBuild;
  readonly id: ModelId;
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
    /* it may become late while the app stays open */
    get late() {
      return lateRun(model, manifest.cycle, now());
    },
    build
  };
}

/** A run has to reach this hour of a day to stand for all of it. */
const AFTERNOON = 14;
interface Speaker {
  readonly run: LiveRun;
  readonly moment: Moment;
}
/** The runs of a chain that reach a moment, those that hold its whole day before those that end in the middle of it. */
export function speakersAt(chain: readonly LiveRun[], ms: number, clock: Clock): readonly Speaker[] {
  const midnight = Math.floor(clock.t(ms) / 24) * 24;
  const afternoon = clock.ms(midnight + AFTERNOON);
  const isWhole = ({ end }: LiveRun): boolean => end >= afternoon;
  return [...chain.filter(isWhole), ...chain.filter(run => !isWhole(run))].flatMap(run => {
    const moment = momentIn(run.build, ms);
    return moment ? [{ run, moment }] : [];
  });
}
