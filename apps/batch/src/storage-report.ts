import { RETENTION_DAYS, type ModelId } from '@av/contracts';
import { historyPrefix, historyRuns } from '@av/contracts/history';
import { routeWeatherPrefix } from '@av/contracts/route-weather';
import { isTopLevelIndexedCopyIndex, retainedIndexedCopies } from './indexed-copy-retention.js';
import { cleanupEligible, readPointer, safeId } from './publication.js';
import type { ObjectStorage } from './storage.js';

interface Bytes { objects: number; bytes: number }
export interface StorageReport {
  model: ModelId; observedAt: string; latestBuildId: string | null;
  /**
   * `builds/{model}/` by part: `raster` (PMTiles), `samples`, `profiles` and `inputs` (the hour-group samples kept as
   * compute inputs, `src-g*`) under `surfaces/`, else the first path segment under the build, `root` for its top files.
   * `retained` is what cleanup keeps: pointer rows whose manifest exists and that are unexpired or latest.
   */
  builds: { retained: Bytes & { parts: Record<string, number> }; unreferenced: Bytes & { parts: Record<string, number> }; cleanupEligible: Bytes; unknownSizes: number };
  /** Why cleanup would delete nothing: no pointer, or the latest manifest is missing (cleanup refuses). */
  cleanupBlocked?: 'no pointer' | 'latest manifest missing';
  /** `series/v1/{model}/`: the copies the next series run of the latest build keeps, the ones it removes (`unindexed`: never finished), and any copies present without a pointer (`unreferenced`). */
  series: { kept: (Bytes & { buildId: string; indexed: boolean })[]; removable: Bytes & { builds: number; unindexed: number }; unreferenced?: Bytes & { builds: number; unindexed: number }; unknownSizes: number };
  /** `launches/v1/{model}/`: a file a run; the launch job removes those of builds the pointer no longer retains. */
  launches: Bytes & { unknownSizes: number };
  /** `history/v1/{model}/`: complete kept runs (both `.bin` and `.json.gz`, not `.withdrawn`) and all stored objects and bytes; nothing removes them yet. */
  history: Bytes & { runs: number; unknownSizes: number };
  /** `xc/v1/{model}/`: a 4-polar precomputed XC file a run; the xc job removes those of builds the pointer no longer retains. */
  xc: Bytes & { unknownSizes: number };
  /** Includes unfinished route input copies so interrupted uploads are counted. */
  routeWeather: Bytes & { unknownSizes: number };
}

const empty = (): Bytes => ({ objects: 0, bytes: 0 });
const add = (total: Bytes, size = 0) => { total.objects++; total.bytes += size; };

function part(key: string, rest: readonly string[]): string {
  if (key.endsWith('.pmtiles')) return 'raster';
  if (rest.length < 2) return 'root';
  if (rest[0] === 'surfaces') return rest[2] === 'profiles' ? 'profiles' : rest.at(-1)!.startsWith('src-') ? 'inputs' : 'samples';
  return rest[0]!;
}

/**
 * Measures what a model holds in R2 and what cleanup and the next series copy would remove, and its launch files: a dry run of both sweeps,
 * with their rules (`cleanupEligible`, `retainedIndexedCopies`). Reads the pointer, heads the retained manifests and lists; writes
 * nothing. Without a pointer neither sweep deletes. A copy in progress belongs to the latest build, which the series
 * rule keeps; the pointer is read again before the series listing.
 */
export async function storageReport(store: ObjectStorage, model: ModelId, now = Date.now(), signal?: AbortSignal): Promise<StorageReport> {
  const { pointer } = await readPointer(store, model, signal);
  const live = new Set<string>();
  for (const item of pointer?.retained ?? []) {
    if ((Date.parse(item.expiresAt) > now || item.buildId === pointer!.latestBuildId) && await store.head(item.manifestKey, signal)) live.add(item.buildId);
  }
  const cleanupBlocked = !pointer ? 'no pointer' as const : live.has(pointer.latestBuildId) ? undefined : 'latest manifest missing' as const;
  const cutoff = now - RETENTION_DAYS * 86_400_000;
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
  // Read again: a build published during the listing is the one the next series run copies.
  const current = (await readPointer(store, model, signal)).pointer, kept = current ? retainedIndexedCopies(current, current.latestBuildId) : new Set<string>();
  const root = `series/v1/${model}/`, copies = new Map<string, Bytes & { indexed: boolean }>();
  let seriesUnknownSizes = 0;
  for (const object of await store.list(root, signal)) {
    const id = object.key.slice(root.length).split('/')[0]!, copy = copies.get(id) ?? { ...empty(), indexed: false };
    if (object.size === undefined) seriesUnknownSizes++;
    add(copy, object.size); copy.indexed ||= isTopLevelIndexedCopyIndex(root, object.key, 'index.json'); copies.set(id, copy);
  }
  const removable = { ...empty(), builds: 0, unindexed: 0 };
  const unreferenced = { ...empty(), builds: 0, unindexed: 0 };
  for (const [id, copy] of copies) {
    if (kept.has(id)) continue;
    const bucket = current ? removable : unreferenced;
    bucket.builds++; bucket.objects += copy.objects; bucket.bytes += copy.bytes; if (!copy.indexed) bucket.unindexed++;
  }
  const total = async (prefix: string) => {
    const tally = { ...empty(), unknownSizes: 0 };
    for (const { size } of await store.list(prefix, signal)) { add(tally, size); if (size === undefined) tally.unknownSizes++; }
    return tally;
  };
  const history = { ...empty(), runs: 0, unknownSizes: 0 }, keptHistory = historyRuns(model);
  for (const { key, size } of await store.list(historyPrefix(model), signal)) { add(history, size); keptHistory.add(key); if (size === undefined) history.unknownSizes++; }
  history.runs = keptHistory.runs().length;
  return {
    model, observedAt: new Date(now).toISOString(), latestBuildId: pointer?.latestBuildId ?? null, builds, ...cleanupBlocked && { cleanupBlocked },
    series: {
      kept: [...copies].filter(([id]) => kept.has(id)).map(([buildId, copy]) => ({ buildId, ...copy })),
      removable, ...unreferenced.builds && { unreferenced }, unknownSizes: seriesUnknownSizes
    },
    history, launches: await total(`launches/v1/${model}/`), xc: await total(`xc/v1/${model}/`),
    routeWeather: await total(routeWeatherPrefix(model, ''))
  };
}

/** The report as a Markdown table for a job summary, in GiB. */
export function storageSummary(report: StorageReport): string {
  const gib = (bytes: number) => (bytes / 2 ** 30).toFixed(2), { builds, series, launches, history, xc, routeWeather } = report;
  const unknownSizes = builds.unknownSizes + series.unknownSizes + launches.unknownSizes + history.unknownSizes + xc.unknownSizes + routeWeather.unknownSizes;
  const rows: [string, number, number][] = [
    ...Object.entries(builds.retained.parts).sort().map(([part, bytes]) => [`Retained builds: ${part}`, NaN, bytes] as [string, number, number]),
    ['Retained builds', builds.retained.objects, builds.retained.bytes],
    ...Object.entries(builds.unreferenced.parts).sort().map(([part, bytes]) => [`Unreferenced builds: ${part}`, NaN, bytes] as [string, number, number]),
    ['Unreferenced builds', builds.unreferenced.objects, builds.unreferenced.bytes],
    ['Cleanup would delete', builds.cleanupEligible.objects, builds.cleanupEligible.bytes],
    ...series.kept.map(copy => [`Series copy kept (${copy.buildId}${copy.indexed ? '' : ', unfinished'})`, copy.objects, copy.bytes] as [string, number, number]),
    ...series.unreferenced ? [[`Unreferenced series copies (${series.unreferenced.builds} copies, ${series.unreferenced.unindexed} unfinished)`, series.unreferenced.objects, series.unreferenced.bytes] as [string, number, number]] : [],
    [`Series run would delete (${series.removable.builds} copies, ${series.removable.unindexed} unfinished)`, series.removable.objects, series.removable.bytes],
    ['Launch files', launches.objects, launches.bytes],
    [`Launch history (${history.runs} runs kept)`, history.objects, history.bytes],
    ['XC files', xc.objects, xc.bytes],
    ['Route weather', routeWeather.objects, routeWeather.bytes]
  ];
  return [`### Storage, ${report.model}, ${report.observedAt}`, '', ...report.cleanupBlocked ? [`Cleanup deletes nothing: ${report.cleanupBlocked}.`, ''] : [],
    ...unknownSizes ? [`${unknownSizes} objects listed without a size count as 0 B.`, ''] : [], '| | Objects | GiB |', '| --- | ---: | ---: |',
    ...rows.map(([label, objects, bytes]) => `| ${label} | ${Number.isNaN(objects) ? '' : objects} | ${gib(bytes)} |`), ''].join('\n');
}
