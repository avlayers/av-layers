/** Which forecasts there are for a place, and the run behind each. The finest grid comes first. */
import { lateRun, rankCatalogModels, type ApiClient, type PinnedBuild } from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import type { LatLon } from '@av/pilot';
import type { Clock } from '../clock.ts';
import type { Choice, Run } from '../feed.ts';
import { blank, lackOf, LOADING, mapReading, ready, unserved, valueOf, worstLack, type Reading } from '../reading.ts';
import type { Asks } from './asks.ts';

export interface LiveRun extends Run {
  readonly build: PinnedBuild;
  readonly id: ModelId;
}
const nameOf = (model: string): string =>
  MODEL_OPTIONS.find(option => option.modelId === model)?.label ?? model.toUpperCase();
export function runFrom(build: PinnedBuild, now: () => number): LiveRun {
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
    /* it may become late while the app stays open */
    get late() {
      return lateRun(manifest.model, manifest.cycle, now());
    },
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

/** Every run of a list that is there; what the others wait for is the rest. */
function together(runs: readonly Reading<LiveRun>[]): Reading<readonly LiveRun[]> {
  const known = runs.flatMap(reading => valueOf(reading) ?? []);
  const lack = worstLack(runs.map(lackOf));
  return lack && !known.length ? lack : ready(known, lack);
}

/** A run that only ends this much later adds nothing, ms. */
const FURTHER_MS = 6 * 3_600_000;
export function createRuns(api: ApiClient, asks: Asks, now: () => number) {
  /** A newer run that is tried before it takes over. */
  let tried: LiveRun | null = null;
  /** One model's newest run. */
  const newest = (model: ModelId): Reading<LiveRun> =>
    tried?.id === model
      ? ready(tried)
      : asks.ask('run', model, async signal => runFrom(await api.latest(model, { signal }), now));
  /** One model's newest run, or the one `before` runs earlier. */
  const run = (model: ModelId, before = 0): Reading<LiveRun> => {
    const last = newest(model);
    if (!before || last.state !== 'ready') return last;
    const { build } = last.value;
    return asks.ask('older', `${build.manifest.buildId}|${before}`, async signal => {
      const older = await earlier(api, model, build, before, signal);
      return older ? runFrom(older, now) : unserved('archive');
    });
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
  /** The runs that together cover the days ahead: the finest, then each that reaches further. None speaks while a finer one may still come. */
  const covering = (place: LatLon): Reading<readonly LiveRun[]> => {
    const ids = models(place);
    if (ids.state !== 'ready') return ids;
    const answers = ids.value.map(id => run(id));
    const open = answers.findIndex(({ state }) => state === 'loading');
    const settled = together(open < 0 ? answers : answers.slice(0, open));
    const links: LiveRun[] = [];
    for (const next of valueOf(settled) ?? [])
      if (!links.length || next.end > links.at(-1)!.end + FURTHER_MS) links.push(next);
    const lack = open < 0 ? lackOf(settled) : LOADING;
    return lack && !links.length ? lack : ready(links, lack);
  };
  /** A model somebody chose once may be gone; then the best one for the place is read. */
  const isServed = (id: string): boolean => valueOf(catalog())?.some(({ model }) => model === id) ?? true;
  /** The runs behind a choice. */
  const chain = (place: LatLon, { model, before = 0 }: Choice): Reading<readonly LiveRun[]> => {
    if (model && isServed(model)) return mapReading(run(model as ModelId, before), only => [only]);
    const links = covering(place);
    if (!before || links.state !== 'ready') return links;
    const older = links.value.map(({ id }) => run(id, before));
    return older.some(({ state }) => state === 'loading') ? LOADING : together(older);
  };

  /** Moves one model to a newer run once everything on the screen has come out of it. Until then, and without a signal, the old one stays. */
  async function move(id: ModelId): Promise<void> {
    const next = runFrom(await api.latest(id), now);
    const isWhole = await asks.rehearse(ask => {
      tried = next;
      try {
        ask();
      } finally {
        tried = null;
      }
    });
    if (!isWhole) throw new Error('The newer run did not come');
    asks.put('run', id, next);
  }
  /** Looks for newer runs of the models in use. */
  async function renew(): Promise<void> {
    const entries = await api.catalog();
    asks.put('catalog', '', entries);
    let trouble: unknown = null;
    for (const [, { id, build }] of asks.held<LiveRun>('run')) {
      const latest = entries.find(({ model }) => model === id)?.latestBuildId;
      if (!latest || latest === build.manifest.buildId) continue;
      /* one model in trouble does not hold the others back */
      await move(id).catch((error: unknown) => {
        trouble ??= error;
      });
    }
    if (trouble) throw trouble;
  }
  return { over, chain, renew };
}
export type Runs = ReturnType<typeof createRuns>;
