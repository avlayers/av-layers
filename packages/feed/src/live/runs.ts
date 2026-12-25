/** Which forecasts there are for a place, and the run behind each. The finest grid comes first. */
import { lateRun, rankCatalogModels, type ApiClient, type PinnedBuild } from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import type { LatLon } from '@av/pilot';
import type { Clock } from '../clock.ts';
import type { Choice, Run } from '../feed.ts';
import { blank, LOADING, mapReading, ready, unserved, valueOf, type Reading } from '../reading.ts';
import type { Asks } from './asks.ts';

export interface LiveRun extends Run {
  readonly build: PinnedBuild;
  readonly id: ModelId;
}
const nameOf = (model: string): string =>
  MODEL_OPTIONS.find(option => option.modelId === model)?.label ?? model.toUpperCase();
export function runFrom(build: PinnedBuild, now: number): LiveRun {
  const { manifest } = build;
  const option = MODEL_OPTIONS.find(({ modelId }) => modelId === manifest.model);
  const shown = renderedFrames(manifest);
  return {
    id: manifest.model,
    model: manifest.model,
    name: nameOf(manifest.model),
    gridKm: (option?.nominalDxMeters ?? 25_000) / 1000,
    cycle: Date.parse(manifest.cycle),
    mapEnd: Date.parse(shown.at(-1)?.validTime ?? manifest.cycle),
    end: Date.parse(manifest.frames.at(-1)?.validTime ?? manifest.cycle),
    late: lateRun(manifest.model, manifest.cycle, now),
    build
  };
}

/** A run has to reach this hour of a day to stand for all of it. */
const AFTERNOON = 14;
/** Puts runs that hold the whole day of a moment before those that end in the middle of it. */
export function wholeDayFirst(ms: number, clock: Clock): (a: Pick<Run, 'end'>, b: Pick<Run, 'end'>) => number {
  const midnight = Math.floor(clock.t(ms) / 24) * 24;
  const afternoon = clock.ms(midnight + AFTERNOON);
  return (a, b) => Number(b.end >= afternoon) - Number(a.end >= afternoon);
}

/** The run `before` runs earlier than the newest one, or a blank when nobody kept it. */
async function earlier(
  api: ApiClient,
  model: ModelId,
  newest: PinnedBuild,
  before: number,
  signal: AbortSignal
): Promise<PinnedBuild | null> {
  const cycleOf = ({ cycle }: { readonly cycle: string }) => Date.parse(cycle);
  const older = (newest.retained ?? [])
    .filter(run => cycleOf(run) < cycleOf(newest.manifest) && !api.isWithdrawn(model, run.buildId))
    .sort((a, b) => cycleOf(b) - cycleOf(a))
    .filter(({ cycle }, i, all) => all.findIndex(run => run.cycle === cycle) === i)[before - 1];
  return older ? api.run(model, older.buildId, { signal }) : null;
}

/** A run that only ends this much later adds nothing, ms. */
const FURTHER_MS = 6 * 3_600_000;
export function createRuns(api: ApiClient, asks: Asks, now: () => number) {
  const newestKey = (model: ModelId) => `${model}|0`;
  /** One model's newest run, or the one `before` runs earlier. */
  const run = (model: ModelId, before = 0): Reading<LiveRun> =>
    asks.ask(
      'run',
      `${model}|${before}`,
      async signal => {
        const newest = await api.latest(model, { signal });
        const build = before ? await earlier(api, model, newest, before, signal) : newest;
        return build ? runFrom(build, now()) : unserved('archive');
      },
      { most: 24 }
    );
  /** What several runs say together: every one that is there. */
  const together = (runs: readonly Reading<LiveRun>[]): Reading<readonly LiveRun[]> => {
    const known = runs.flatMap(reading => valueOf(reading) ?? []);
    if (known.length) return ready(known);
    return runs.some(({ state }) => state === 'loading') ? LOADING : blank('failed');
  };
  const catalog = () => asks.ask('catalog', '', signal => api.catalog({ signal }));
  /** Models that cover a place, the finest first. */
  const models = (place: LatLon): Reading<readonly ModelId[]> => {
    const all = catalog();
    if (all.state !== 'ready') return all;
    const ranked = rankCatalogModels({ models: all.value, lat: place.lat, lon: place.lon, nowMs: now() })
      .filter(({ tier }) => tier === 0)
      .map(({ model }) => model.model as ModelId);
    return ranked.length ? ready(ranked) : blank('outside');
  };
  /** Every model over a place. */
  const over = (place: LatLon): Reading<readonly LiveRun[]> => {
    const ids = models(place);
    return ids.state === 'ready' ? together(ids.value.map(id => run(id))) : ids;
  };
  /** The runs that together cover the days ahead under a choice: the finest, then each that reaches further. */
  const chain = (place: LatLon, { model, before = 0 }: Choice): Reading<readonly LiveRun[]> => {
    if (model) return mapReading(run(model as ModelId, before), only => [only]);
    const all = over(place);
    if (all.state !== 'ready') return all;
    const links: LiveRun[] = [];
    for (const next of all.value) if (!links.length || next.end > links.at(-1)!.end + FURTHER_MS) links.push(next);
    if (!before) return ready(links);
    const older = links.map(({ id }) => run(id, before));
    if (older.some(({ state }) => state === 'loading')) return LOADING;
    return ready(older.flatMap(reading => valueOf(reading) ?? []));
  };

  /** Moves one model to a newer run, once `follow` has loaded what the screen shows of it. */
  async function move(held: LiveRun, newest: string, follow: Follow): Promise<void> {
    const key = newestKey(held.id);
    const isSame = newest === held.build.manifest.buildId;
    const next = runFrom(isSame ? held.build : await api.latest(held.id), now());
    if (next.build !== held.build) {
      await follow(next, held);
      /* "one before" now means another run */
      for (const [old] of asks.held('run')) if (old !== key && old.startsWith(`${held.id}|`)) asks.drop('run', old);
    } else if (next.late === held.late) return;
    asks.put('run', key, next);
  }
  /** Newer runs take the place of the ones in use. Without a signal everything stays. */
  async function renew(follow: Follow): Promise<void> {
    const entries = await api.catalog();
    asks.put('catalog', '', entries);
    await Promise.all(
      asks.held<LiveRun>('run').map(async ([key, held]) => {
        const newest = entries.find(({ model }) => model === held.id)?.latestBuildId;
        if (newest && key === newestKey(held.id)) await move(held, newest, follow);
      })
    );
  }
  return { run, over, chain, renew };
}
type Follow = (next: LiveRun, held: LiveRun) => Promise<void>;
export type Runs = ReturnType<typeof createRuns>;
