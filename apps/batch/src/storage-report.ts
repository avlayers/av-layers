import { DAY_MS } from '@av/contracts/time';
import { RETENTION_DAYS, type ModelId } from '@av/contracts';
import { historyPrefix, historyRuns } from '@av/contracts/history';
import { legacyRouteWeatherPrefixes, routeWeatherKey, routeWeatherPrefix } from '@av/contracts/route-weather';
import { seriesPrefix } from '@av/contracts/wind-series';
import { isTopLevelIndexedCopyIndex, retainedIndexedCopies } from './indexed-copy-retention.js';
import { cleanupEligible, readPointer, safeId } from './publication.js';
import type { ObjectStorage } from './storage.js';

interface Bytes { objects: number; bytes: number }
interface IndexedCopyBucket extends Bytes { builds: number; unindexed: number }
interface IndexedCopyEntry extends Bytes { buildId: string; indexed: boolean }
interface IndexedCopyReport extends Bytes {
  kept: IndexedCopyEntry[];
  removable: IndexedCopyBucket;
  unreferenced?: IndexedCopyBucket;
  unknownSizes: number;
}
export interface StorageReport {
  model: ModelId;
  observedAt: string;
  /** Latest build ID from the initial pointer read used for `builds`. */
  latestBuildId: string | null;
  /** Latest build ID from the pointer sampled before listing `series` and `routeWeather` for their stable-pointer cleanup projection. */
  projectionLatestBuildId: string | null;
  /**
   * `builds/{model}/` by part: `raster` (PMTiles), `samples`, `profiles` and `inputs` (the hour-group samples kept as
   * compute inputs, `src-g*`) under `surfaces/`, else the first path segment under the build, `root` for its top files.
   * `retained` is what cleanup keeps: pointer rows whose manifest exists and that are unexpired or latest.
   */
  builds: { retained: Bytes & { parts: Record<string, number> }; unreferenced: Bytes & { parts: Record<string, number> }; cleanupEligible: Bytes; unknownSizes: number };
  /** Why cleanup would delete nothing: no pointer, or the latest manifest is missing (cleanup refuses). */
  cleanupBlocked?: 'no pointer' | 'latest manifest missing';
  /** `series/v1/{model}/`: totals, kept copies, projected removals for a stable pointer (`projectionLatestBuildId`), and unreferenced copies without a pointer. `indexed` checks top-level `index.json` presence and cannot prove integrity. */
  series: IndexedCopyReport;
  /** `launches/v1/{model}/`: a file a run; the launch job removes those of builds the pointer no longer retains. */
  launches: Bytes & { unknownSizes: number };
  /** `history/v1/{model}/`: complete kept runs (both `.bin` and `.json.gz`, not `.withdrawn`) and all stored objects and bytes; nothing removes them yet. */
  history: Bytes & { runs: number; unknownSizes: number };
  /** `xc/v1/{model}/`: a 4-polar precomputed XC file a run; the xc job removes those of builds the pointer no longer retains. */
  xc: Bytes & { unknownSizes: number };
  /** `route-weather/v3/{model}/` (plus transitional `v2`/`v1` drain): totals, kept copies, projected removals for a stable pointer (`projectionLatestBuildId`), and unreferenced copies without a pointer. `indexed` checks top-level `index.bin` presence and cannot prove integrity. */
  routeWeather: IndexedCopyReport;
}

const empty = (): Bytes => ({ objects: 0, bytes: 0 });
const add = (total: Bytes, size = 0) => { total.objects++; total.bytes += size; };

function part(key: string, rest: readonly string[]): string {
  if (rest.length < 2) return 'root';
  if (rest[0] === 'surfaces') return rest[2] === 'profiles' ? 'profiles' : rest.at(-1)!.startsWith('src-') ? 'inputs' : 'samples';
  return rest[0]!;
}

async function classifyIndexedCopies(
  store: ObjectStorage,
  roots: readonly string[],
  indexFile: string,
  hasPointer: boolean,
  keptIds: ReadonlySet<string>,
  signal?: AbortSignal
): Promise<IndexedCopyReport> {
  const total = empty();
  const kept: IndexedCopyEntry[] = [];
  const removable: IndexedCopyBucket = { ...empty(), builds: 0, unindexed: 0 };
  const unreferenced: IndexedCopyBucket = { ...empty(), builds: 0, unindexed: 0 };
  let unknownSizes = 0;
  for (const root of roots) {
    const copies = new Map<string, Bytes & { indexed: boolean }>();
    for (const object of await store.list(root, signal)) {
      if (!object.key.startsWith(root)) continue;
      const id = object.key.slice(root.length).split('/')[0]!;
      const copy = copies.get(id) ?? { ...empty(), indexed: false };
      if (object.size === undefined) unknownSizes++;
      add(total, object.size);
      add(copy, object.size);
      copy.indexed ||= isTopLevelIndexedCopyIndex(root, object.key, indexFile);
      copies.set(id, copy);
    }
    for (const [buildId, copy] of copies) {
      if (keptIds.has(buildId)) {
        kept.push({ buildId, ...copy });
        continue;
      }
      const bucket = hasPointer ? removable : unreferenced;
      bucket.builds++;
      bucket.objects += copy.objects;
      bucket.bytes += copy.bytes;
      if (!copy.indexed) bucket.unindexed++;
    }
  }
  return {
    ...total,
    kept,
    removable,
    ...unreferenced.builds && { unreferenced },
    unknownSizes
  };
}

/**
 * Read-only storage dry run for one model under `cleanupEligible` and `retainedIndexedCopies`.
 * Reads the initial pointer (`latestBuildId`), heads retained manifests, lists `builds/`, re-reads the pointer
 * (`projectionLatestBuildId`), and lists `series/`, `route-weather/`, `history/`, `launches/`, and `xc/`.
 * Classifies `series` (`index.json`) and `routeWeather` (`index.bin`) as a stable-pointer cleanup projection;
 * without a pointer both report unreferenced copies and project zero deletions. Top-level index presence
 * cannot prove payload or digest integrity.
 */
export async function storageReport(store: ObjectStorage, model: ModelId, now = Date.now(), signal?: AbortSignal): Promise<StorageReport> {
  const { pointer } = await readPointer(store, model, signal);
  const live = new Set<string>();
  for (const item of pointer?.retained ?? []) {
    if ((Date.parse(item.expiresAt) > now || item.buildId === pointer!.latestBuildId) && await store.head(item.manifestKey, signal)) live.add(item.buildId);
  }
  const cleanupBlocked = !pointer ? 'no pointer' as const : live.has(pointer.latestBuildId) ? undefined : 'latest manifest missing' as const;
  const cutoff = now - RETENTION_DAYS * DAY_MS;
  const builds: StorageReport['builds'] = { retained: { ...empty(), parts: {} }, unreferenced: { ...empty(), parts: {} }, cleanupEligible: empty(), unknownSizes: 0 };
  const prefix = `builds/${model}/`;
  const batches = store.listBuilds ? store.listBuilds(prefix, signal) : (async function* () { yield await store.list(prefix, signal); })();
  for await (const objects of batches) {
    const groups = new Map<string, typeof objects>();
    for (const object of objects) {
      const [id = '', ...rest] = object.key.slice(prefix.length).split('/');
      const side = live.has(id) ? builds.retained : builds.unreferenced, name = part(object.key, rest);
      if (object.size === undefined) builds.unknownSizes++;
      add(side, object.size); side.parts[name] = (side.parts[name] ?? 0) + (object.size ?? 0);
      if (!rest.length || !safeId(id)) continue;
      const group = groups.get(id) ?? []; group.push(object); groups.set(id, group);
    }
    if (cleanupBlocked) continue;
    for (const [id, group] of groups) if (cleanupEligible(id, group, live, cutoff)) for (const object of group) add(builds.cleanupEligible, object.size);
  }
  // Read again: a build published during the builds listing drives the stable-pointer copy cleanup projection.
  const current = (await readPointer(store, model, signal)).pointer;
  const kept = current ? retainedIndexedCopies(current, current.latestBuildId) : new Set<string>();
  const series = await classifyIndexedCopies(store, [seriesPrefix(model, '')], 'index.json', Boolean(current), kept, signal);
  // Transitional v4 + v3 + v2 + v1 classification while v1-v3 drain; remove legacyRouteWeatherPrefixes once `route-weather/v3/` is empty and `pnpm release:matrix` clears 'route weather v3' (not before 2027-01-08).
  const routeWeather = await classifyIndexedCopies(
    store, [routeWeatherPrefix(model, ''), ...legacyRouteWeatherPrefixes(model)], routeWeatherKey('').slice(1), Boolean(current), kept, signal
  );
  const total = async (prefix: string) => {
    const tally = { ...empty(), unknownSizes: 0 };
    for (const { size } of await store.list(prefix, signal)) { add(tally, size); if (size === undefined) tally.unknownSizes++; }
    return tally;
  };
  const history = { ...empty(), runs: 0, unknownSizes: 0 }, keptHistory = historyRuns(model);
  for (const { key, size } of await store.list(historyPrefix(model), signal)) { add(history, size); keptHistory.add(key); if (size === undefined) history.unknownSizes++; }
  history.runs = keptHistory.runs().length;
  return {
    model,
    observedAt: new Date(now).toISOString(),
    latestBuildId: pointer?.latestBuildId ?? null,
    projectionLatestBuildId: current?.latestBuildId ?? null,
    builds,
    ...cleanupBlocked && { cleanupBlocked },
    series,
    history,
    launches: await total(`launches/v1/${model}/`),
    xc: await total(`xc/v1/${model}/`),
    routeWeather
  };
}

/** The report as a Markdown table for a job summary, in GiB. */
export function storageSummary(report: StorageReport): string {
  const gib = (bytes: number) => (bytes / 2 ** 30).toFixed(2), { builds, series, launches, history, xc, routeWeather } = report;
  const unknownSizes = builds.unknownSizes + series.unknownSizes + launches.unknownSizes + history.unknownSizes + xc.unknownSizes + routeWeather.unknownSizes;
  const copyRows = (
    singular: string,
    plural: string,
    cleanupLabel: string,
    totalLabel: string,
    copies: IndexedCopyReport
  ): [string, number, number][] => [
    ...copies.kept.map(
      copy => [`${singular} kept (${copy.buildId}${copy.indexed ? '' : ', unfinished'})`, copy.objects, copy.bytes] as [string, number, number]
    ),
    ...copies.unreferenced
      ? [[`Unreferenced ${plural} (${copies.unreferenced.builds} copies, ${copies.unreferenced.unindexed} unfinished)`, copies.unreferenced.objects, copies.unreferenced.bytes] as [string, number, number]]
      : [],
    [`${cleanupLabel} (${copies.removable.builds} copies, ${copies.removable.unindexed} unfinished)`, copies.removable.objects, copies.removable.bytes],
    [totalLabel, copies.objects, copies.bytes]
  ];
  const rows: [string, number, number][] = [
    ...Object.entries(builds.retained.parts).sort().map(([part, bytes]) => [`Retained builds: ${part}`, NaN, bytes] as [string, number, number]),
    ['Retained builds', builds.retained.objects, builds.retained.bytes],
    ...Object.entries(builds.unreferenced.parts).sort().map(([part, bytes]) => [`Unreferenced builds: ${part}`, NaN, bytes] as [string, number, number]),
    ['Unreferenced builds', builds.unreferenced.objects, builds.unreferenced.bytes],
    ['Cleanup would delete', builds.cleanupEligible.objects, builds.cleanupEligible.bytes],
    ...copyRows('Series copy', 'series copies', 'Series run would delete', 'Series copies', series),
    ['Launch files', launches.objects, launches.bytes],
    [`Launch history (${history.runs} runs kept)`, history.objects, history.bytes],
    ['XC files', xc.objects, xc.bytes],
    ...copyRows('Route weather copy', 'route weather copies', 'Route weather cleanup would delete', 'Route weather', routeWeather)
  ];
  const changed = report.latestBuildId !== report.projectionLatestBuildId;
  const projectionNote = report.projectionLatestBuildId
    ? `Copy cleanup projection assumes a stable pointer: sampled ${report.projectionLatestBuildId}${changed ? ' (changed during listing)' : ''}.`
    : `Copy cleanup projection assumes a stable pointer: sampled no pointer${changed ? ' (lost during listing)' : ''} and deletes nothing.`;
  return [
    `### Storage, ${report.model}, ${report.observedAt}`,
    '',
    `Initial latest: ${report.latestBuildId ?? 'none'}. ${projectionNote} Index presence checks the top-level key and cannot prove integrity.`,
    '',
    ...report.cleanupBlocked ? [`Cleanup deletes nothing: ${report.cleanupBlocked}.`, ''] : [],
    ...unknownSizes ? [`${unknownSizes} objects listed without a size count as 0 B.`, ''] : [],
    '| | Objects | GiB |',
    '| --- | ---: | ---: |',
    ...rows.map(([label, objects, bytes]) => `| ${label} | ${Number.isNaN(objects) ? '' : objects} | ${gib(bytes)} |`),
    ''
  ].join('\n');
}
