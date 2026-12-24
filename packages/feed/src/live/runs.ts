/** Which forecasts there are for a place, and the run behind each. The finest grid comes first. */
import { lateRun, rankCatalogModels, type ApiClient, type PinnedBuild } from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import type { LatLon } from '@av/pilot';
import type { Choice, Run } from '../feed.ts';
import { blank, LOADING, ready, unserved, valueOf, type Reading } from '../reading.ts';
import type { Asks } from './asks.ts';

export interface LiveRun extends Run {
  readonly build: PinnedBuild;
  readonly id: ModelId;
}
const HOUR_MS = 3_600_000;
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

export function createRuns(api: ApiClient, asks: Asks, now: () => number) {
  /** One model's newest run, or the one `before` runs earlier. */
  const run = (model: ModelId, before = 0): Reading<LiveRun> =>
    asks.ask(
      'run',
      `${model}|${before}`,
      async signal => {
        const latest = await api.latest(model, { signal });
        if (!before) return runFrom(latest, now());
        const older = [...(latest.retained ?? [])]
          .filter(
            ({ cycle, buildId }) =>
              Date.parse(cycle) < Date.parse(latest.manifest.cycle) && !api.isWithdrawn(model, buildId)
          )
          .sort((a, b) => Date.parse(b.cycle) - Date.parse(a.cycle))
          .filter(({ cycle }, i, all) => all.findIndex(other => other.cycle === cycle) === i)[before - 1];
        return older ? runFrom(await api.run(model, older.buildId, { signal }), now()) : unserved('archive');
      },
      { most: 24 }
    );
  const catalog = () => asks.ask('catalog', '', signal => api.catalog({ signal }));
  /** Newer runs take the place of the ones in use, each once `follow` has loaded what the screen shows of it. Without a signal everything stays. */
  async function renew(follow: (next: LiveRun, held: LiveRun) => Promise<void>): Promise<void> {
    const entries = await api.catalog();
    asks.put('catalog', '', entries);
    await Promise.all(
      asks.held<LiveRun>('run').map(async ([key, held]) => {
        const newest = entries.find(({ model }) => model === held.id)?.latestBuildId;
        if (key !== `${held.id}|0` || !newest) return;
        const next = runFrom(newest === held.build.manifest.buildId ? held.build : await api.latest(held.id), now());
        if (next.build === held.build && next.late === held.late) return;
        if (next.build !== held.build) {
          await follow(next, held);
          /* "one before" now means another run */
          for (const [old] of asks.held('run')) if (old !== key && old.startsWith(`${held.id}|`)) asks.drop('run', old);
        }
        asks.put('run', key, next);
      })
    );
  }
  const models = (place: LatLon): Reading<readonly ModelId[]> => {
    const all = catalog();
    if (all.state !== 'ready') return all;
    const ranked = rankCatalogModels({ models: all.value, lat: place.lat, lon: place.lon, nowMs: now() })
      .filter(({ tier }) => tier === 0)
      .map(({ model }) => model.model as ModelId);
    return ranked.length ? ready(ranked) : blank('outside');
  };
  return {
    run,
    models,
    renew,
    /** Every model over a place. */
    over(place: LatLon): Reading<readonly LiveRun[]> {
      const ids = models(place);
      if (ids.state !== 'ready') return ids;
      const runs = ids.value.map(id => run(id));
      const known = runs.flatMap(reading => valueOf(reading) ?? []);
      return known.length ? ready(known) : runs.some(({ state }) => state === 'loading') ? LOADING : blank('failed');
    },
    /** The runs that together cover the days ahead under a choice: the finest, then each that reaches further. */
    chain(place: LatLon, { model, before = 0 }: Choice): Reading<readonly LiveRun[]> {
      if (model) {
        const one = run(model as ModelId, before);
        return one.state === 'ready' ? ready([one.value]) : one;
      }
      const all = this.over(place);
      if (all.state !== 'ready') return all;
      const out: LiveRun[] = [];
      for (const next of all.value) if (!out.length || next.end > out.at(-1)!.end + 6 * HOUR_MS) out.push(next);
      if (!before) return ready(out);
      const older = out.map(({ id }) => run(id, before));
      return older.some(({ state }) => state === 'loading')
        ? LOADING
        : ready(older.flatMap(reading => valueOf(reading) ?? []));
    }
  };
}
export type Runs = ReturnType<typeof createRuns>;
