/** Which forecasts speak for a place, and the run behind each. The finest grid comes first. */
import { rankCatalogModels, type ApiClient } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import type { LatLon } from '@av/pilot';
import type { Choice } from '../../feed.ts';
import { blank, lackOf, LOADING, mapReading, ready, valueOf, worstLack, type Reading } from '../../reading.ts';
import type { Asks } from '../asks.ts';
import { createReach, type Reach } from './reach.ts';
import type { LiveRun } from './run.ts';
import { createStock, type Listed } from './stock.ts';

export { speakersAt, type LiveRun } from './run.ts';

/** Every run of a list that is there; what the others wait for is the rest. */
function together(runs: readonly Reading<LiveRun>[]): Reading<readonly LiveRun[]> {
  const known = runs.flatMap(reading => valueOf(reading) ?? []);
  const lack = worstLack(runs.map(lackOf));
  return lack && !known.length ? lack : ready(known, lack);
}

/** Places whose models are remembered for a list. */
const MOST_PLACES = 2000;
/** Models that reach a place, the finest first and those that are late last: as things stood when the list came, for a phone may keep it for hours. */
function createModels() {
  const byList = new WeakMap<Listed, Map<string, readonly ModelId[]>>();
  return (listed: Listed, { lat, lon }: LatLon): readonly ModelId[] => {
    const places = byList.get(listed) ?? new Map<string, readonly ModelId[]>();
    byList.set(listed, places);
    const key = `${lat},${lon}`;
    const held = places.get(key);
    if (held) return held;
    const models = rankCatalogModels({ models: listed.entries, lat, lon, nowMs: listed.at })
      .filter(({ tier }) => tier === 0)
      .map(({ model }) => model.model as ModelId);
    if (places.size >= MOST_PLACES) places.clear();
    places.set(key, models);
    return models;
  };
}

/** A run that only ends this much later adds nothing, ms. */
const FURTHER_MS = 6 * 3_600_000;
export function createRuns(api: ApiClient, asks: Asks, now: () => number) {
  const { listed, run, renew } = createStock(api, asks, now);
  const reach = createReach(api, asks);
  const modelsAt = createModels();
  const models = (place: LatLon): Reading<readonly ModelId[]> => mapReading(listed(), list => modelsAt(list, place));
  /** Every model over a place. */
  const over = (place: LatLon): Reading<readonly LiveRun[]> => {
    const ids = models(place);
    if (ids.state !== 'ready') return ids;
    const all = together(ids.value.map(id => run(id)));
    return mapReading(all, runs => runs.filter(one => reach.hasForSure(one, place)));
  };
  /** The runs that together cover the days ahead: the finest, then each that reaches further. None speaks while a finer one may still come. */
  const covering = (place: LatLon, has: Reach['has']): Reading<readonly LiveRun[]> => {
    const ids = models(place);
    if (ids.state !== 'ready') return ids;
    const answers = ids.value.map(id => run(id));
    const open = answers.findIndex(({ state }) => state === 'loading');
    const settled = together(open < 0 ? answers : answers.slice(0, open));
    const links: LiveRun[] = [];
    for (const next of valueOf(settled) ?? [])
      if (has(next, place) && (!links.length || next.end > links.at(-1)!.end + FURTHER_MS)) links.push(next);
    const lack = open < 0 ? lackOf(settled) : LOADING;
    return links.length ? ready(links, lack) : (lack ?? blank('outside'));
  };
  const isServed = (id: string): boolean =>
    valueOf(listed())?.entries.some(({ model, available }) => model === id && available) ?? true;
  /**
   * The runs behind a choice. A chosen model that is out of service or has nothing there leaves the word to the best one. `isSure` asks the
   * server whether the place is left out, where nobody knows that yet.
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
    return older.some(({ state }) => state === 'loading') ? LOADING : together(older);
  };
  return { over, chain, renew, leaveOut: reach.leaveOut };
}
export type Runs = ReturnType<typeof createRuns>;
