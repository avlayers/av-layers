/** The forecasts for a place, and the run of each. The finest grid comes first. */
import { rankCatalogModels, type ApiClient } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import type { LatLon } from '@av/pilot';
import type { Choice } from '../../feed.ts';
import { blank, lackOf, LOADING, mapReading, ready, valueOf, worstLack, type Reading } from '../../reading.ts';
import type { RequestCache } from '../requests.ts';
import { createCatalogue, type ModelList } from './catalogue.ts';
import { createReach, type Reach } from './reach.ts';
import type { LiveRun } from './run.ts';

export { runsWith, type LiveRun } from './run.ts';

/** All loaded runs of a list, or the state of the others if there are none. */
function joined(runs: readonly Reading<LiveRun>[]): Reading<readonly LiveRun[]> {
  const known = runs.flatMap(reading => valueOf(reading) ?? []);
  const lack = worstLack(runs.map(lackOf));
  return lack && !known.length ? lack : ready(known, lack);
}

/** Greatest number of places for which the models are cached. */
const MAX_PLACES = 2000;
/** The models for a place, finest first and outdated ones last, at the time the list was loaded. A phone can cache the list for hours. */
function createModels() {
  const byList = new WeakMap<ModelList, Map<string, readonly ModelId[]>>();
  return (listed: ModelList, { lat, lon }: LatLon): readonly ModelId[] => {
    const places = byList.get(listed) ?? new Map<string, readonly ModelId[]>();
    byList.set(listed, places);
    const key = `${lat},${lon}`;
    const held = places.get(key);
    if (held) return held;
    const models = rankCatalogModels({ models: listed.entries, lat, lon, nowMs: listed.at })
      .filter(({ tier }) => tier === 0)
      .map(({ model }) => model.model as ModelId);
    if (places.size >= MAX_PLACES) places.clear();
    places.set(key, models);
    return models;
  };
}

/** Least additional time of a run that is added, ms. */
const MIN_EXTENSION_MS = 6 * 3_600_000;
export function createRuns(api: ApiClient, requests: RequestCache, now: () => number) {
  const { listed, run, renew } = createCatalogue(api, requests, now);
  const reach = createReach(api, requests);
  const modelsAt = createModels();
  const models = (place: LatLon): Reading<readonly ModelId[]> => mapReading(listed(), list => modelsAt(list, place));
  /** All models for a place. */
  const over = (place: LatLon): Reading<readonly LiveRun[]> => {
    const ids = models(place);
    if (ids.state !== 'ready') return ids;
    const all = joined(ids.value.map(id => run(id)));
    return mapReading(all, runs => runs.filter(one => reach.hasForSure(one, place)));
  };
  /** The runs that together have the days ahead: the finest one, then those that end later. Empty while a finer one can still arrive. */
  const covering = (place: LatLon, has: Reach['has']): Reading<readonly LiveRun[]> => {
    const ids = models(place);
    if (ids.state !== 'ready') return ids;
    const answers = ids.value.map(id => run(id));
    const open = answers.findIndex(({ state }) => state === 'loading');
    const settled = joined(open < 0 ? answers : answers.slice(0, open));
    const links: LiveRun[] = [];
    for (const next of valueOf(settled) ?? [])
      if (has(next, place) && (!links.length || next.end > links.at(-1)!.end + MIN_EXTENSION_MS)) links.push(next);
    const lack = open < 0 ? lackOf(settled) : LOADING;
    return links.length ? ready(links, lack) : (lack ?? blank('outside'));
  };
  const isServed = (id: string): boolean =>
    valueOf(listed())?.entries.some(({ model, available }) => model === id && available) ?? true;
  /**
   * The runs for a choice. If the selected model is out of service or has no data there, the best one is used. `isSure` asks the server
   * whether the place is excluded, if that is not known yet.
   */
  const chain = (place: LatLon, { model, before = 0 }: Choice, isSure = false): Reading<readonly LiveRun[]> => {
    const has = isSure ? reach.hasForSure : reach.has;
    if (model && isServed(model)) {
      const own = run(model as ModelId, before);
      if (own.state !== 'ready' || has(own.value, place)) return mapReading(own, only => [only]);
    }
    const links = covering(place, has);
    if (!before || links.state !== 'ready') return links;
    const older = links.value.map(({ id }) => run(id, before));
    return older.some(({ state }) => state === 'loading') ? LOADING : joined(older);
  };
  return { over, chain, renew, leaveOut: reach.leaveOut };
}
export type Runs = ReturnType<typeof createRuns>;
