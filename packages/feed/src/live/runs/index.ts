/** The forecasts for a place, and the run of each. The finest grid comes first. */
import { rankCatalogModels, type ApiClient } from '@av/client';
import { withinGeographicBounds } from '@av/contracts/geometry';
import type { ModelId } from '@av/contracts/publication';
import type { LatLon } from '@av/pilot';
import { Cache } from '@av/air/cache';
import { HOUR_MS } from '@av/air/math';
import type { Choice } from '../../feed.ts';
import { blank, lackOf, LOADING, mapReading, ready, valueOf, worstLack, type Reading } from '../../reading.ts';
import type { RequestCache } from '../requests.ts';
import { createCatalogue, type ModelList, type Storage } from './catalogue.ts';
import { isUnread } from './newer.ts';
import { createReach, type Reach } from './reach.ts';
import type { LiveRun } from './run.ts';
import { watchWithdrawals } from './withdrawals.ts';
import { createSuccession } from './succession.ts';

export { beyondRuns, inOrder, nameOf, runsWith, type LiveRun, type RunAtMoment } from './run.ts';

/** All loaded runs of the models, or the state of the others if there are none. */
function joined(
  runs: readonly Reading<LiveRun>[],
  models: Reading<unknown> | null = null
): Reading<readonly LiveRun[]> {
  const known = runs.flatMap(reading => valueOf(reading) ?? []);
  const lack = worstLack([models && lackOf(models), ...runs.map(lackOf)]);
  return lack && !known.length ? lack : ready(known, lack);
}

/**
 * The usable models for a place, finest first and outdated ones last, at the time the list was loaded. A phone can cache the list for hours.
 * Some are missing if they could not be read, if all have expired, or in a list from the phone.
 */
function modelsIn({ entries, at, isStored }: ModelList, { lat, lon }: LatLon): Reading<readonly ModelId[]> {
  const ids = rankCatalogModels({ models: entries, lat, lon, nowMs: at })
    .filter(({ tier }) => tier === 0)
    .map(({ model }) => model.model as ModelId);
  const others = entries.filter(({ bounds }) => withinGeographicBounds(lat, lon, bounds));
  if (!ids.length && (isStored || others.length)) return blank('failed');
  return ready(ids, isStored || others.some(isUnread) ? blank('failed') : null);
}
/** Greatest number of places with cached models: the launches of a wide view. */
const MAX_PLACES = 4000;

/** Least additional time of a run that is added, ms. */
const MIN_EXTENSION_MS = 6 * HOUR_MS;

/** Adds the run in `candidates` whose map ends last, in rank order, if its map goes past every run in `covered`. */
function withLongestMap(
  candidates: readonly LiveRun[],
  kept: readonly LiveRun[],
  covered: readonly LiveRun[] = kept
): readonly LiveRun[] {
  let limit = -Infinity;
  for (const { mapUntil } of covered) if (mapUntil > limit) limit = mapUntil;
  let extra: LiveRun | null = null;
  for (const run of candidates)
    if (run.mapUntil > limit) {
      limit = run.mapUntil;
      extra = run;
    }
  return extra ? candidates.filter(run => kept.includes(run) || run === extra) : kept;
}
export function createRuns(
  api: ApiClient,
  requests: RequestCache,
  now: () => number,
  storage: Storage,
  signal?: AbortSignal,
  isMoving = (): boolean => false
) {
  /* Another model can hold up renewal after the catalogue has already withdrawn a run. */
  if (signal) {
    const stop = api.onWithdrawal(() => requests.notify());
    signal.addEventListener('abort', stop, { once: true });
  }
  const catalogue = createCatalogue(api, requests, now, storage);
  const { listed, run } = catalogue;
  const checkDevice = watchWithdrawals(api, now, storage, signal);
  const renewRuns = createSuccession(catalogue, api, requests, signal);
  const renew = async (): Promise<boolean> => {
    if (checkDevice) await checkDevice();
    return renewRuns();
  };
  const reach = createReach(api, requests, isMoving);
  const known = new Cache<string, Reading<readonly ModelId[]>>(MAX_PLACES);
  const models = (place: LatLon): Reading<readonly ModelId[]> => {
    const list = listed();
    if (list.state !== 'ready') return list;
    return known.of(`${place.lat},${place.lon}`, () => modelsIn(list.value, place), [list.value]);
  };
  const lists = new Cache<string, readonly LiveRun[]>(100);
  /** All models for a place. */
  const over = (place: LatLon): Reading<readonly LiveRun[]> => {
    const ids = models(place);
    if (ids.state !== 'ready') return ids;
    const all = joined(
      ids.value.map(id => run(id)),
      ids
    );
    return mapReading(all, runs => {
      const there = runs.filter(one => reach.hasForSure(one, place));
      return lists.of(`${place.lat},${place.lon}`, () => there, there);
    });
  };
  /** The runs that together have the days ahead: the finest one, then those that end later. Empty while a finer one can still arrive. */
  const covering = (place: LatLon, has: Reach['has']): Reading<readonly LiveRun[]> => {
    const ids = models(place);
    if (ids.state !== 'ready') return ids;
    const answers = ids.value.map(id => run(id));
    const open = answers.findIndex(({ state }) => state === 'loading');
    const settled = joined(open < 0 ? answers : answers.slice(0, open), ids);
    const available = (valueOf(settled) ?? []).filter(next => has(next, place));
    const links: LiveRun[] = [];
    for (const next of available)
      if (!links.length || next.end > links.at(-1)!.end + MIN_EXTENSION_MS) links.push(next);
    const all = open < 0 ? withLongestMap(available, links) : links;
    const lack = open < 0 ? lackOf(settled) : LOADING;
    return all.length ? ready(all, lack) : (lack ?? blank('outside'));
  };
  const isServed = (id: string): boolean =>
    valueOf(listed())?.entries.some(({ model, available }) => model === id && available) ?? true;
  /**
   * The runs for a choice. After the last hour of the selected model the best ones follow, and they replace it if it is out of service or has
   * no data there. `isSure` asks the server whether the place is excluded, if that is not known yet.
   */
  const chain = (place: LatLon, { model, before }: Choice, isSure = false): Reading<readonly LiveRun[]> => {
    const has = isSure ? reach.hasForSure : reach.has;
    const own = model && (before !== undefined || isServed(model)) ? run(model as ModelId, before) : null;
    if (own && (before !== undefined || own.state !== 'ready')) return mapReading(own, only => [only]);
    const best = covering(place, has);
    const first = own && valueOf(own);
    if (!first || !has(first, place)) return best;
    const pool = valueOf(best) ?? [];
    const later = pool.filter(({ end }) => end > first.end + MIN_EXTENSION_MS);
    const lack = lackOf(best);
    const tail = lack?.state !== 'loading' ? withLongestMap(pool, later, [first, ...later]) : later;
    return ready([first, ...tail], lack);
  };
  return { over, chain, renew, checkDevice, leaveOut: reach.leaveOut };
}
export type Runs = ReturnType<typeof createRuns>;
