import { RETENTION_DAYS, type ModelId } from '@av/contracts';
import { cleanupEligible, readPointer, safeId } from './publication.js';
import type { ObjectStorage } from './storage.js';
import { seriesKept } from './wind-series.js';

interface Bytes { objects: number; bytes: number }
export interface StorageReport {
  model: ModelId; observedAt: string; latestBuildId: string | null;
  /** `builds/{model}/` by part: the first path segment under the build, `raster` for PMTiles, `root` for files at its top. */
  builds: { retained: Bytes & { parts: Record<string, number> }; unreferenced: Bytes & { parts: Record<string, number> }; cleanupEligible: Bytes };
  /** `series/v1/{model}/`: the copies the next series run keeps, and the ones it would remove (`unindexed`: copies never finished). */
  series: { kept: (Bytes & { buildId: string; indexed: boolean })[]; removable: Bytes & { builds: number; unindexed: number } };
}

const empty = (): Bytes => ({ objects: 0, bytes: 0 });
const add = (total: Bytes, size = 0) => { total.objects++; total.bytes += size; };

/**
 * Measures what a model holds in R2 and what cleanup and the next series copy would remove. Lists and reads the
 * pointer only: a dry run of both sweeps. A copy in progress belongs to the latest build, which the series rule keeps.
 */
export async function storageReport(store: ObjectStorage, model: ModelId, now = Date.now(), signal?: AbortSignal): Promise<StorageReport> {
  const { pointer } = await readPointer(store, model, signal);
  const retainedIds = new Set(pointer?.retained.map(item => item.buildId)), cutoff = now - RETENTION_DAYS * 86_400_000;
  const builds: StorageReport['builds'] = { retained: { ...empty(), parts: {} }, unreferenced: { ...empty(), parts: {} }, cleanupEligible: empty() };
  const prefix = `builds/${model}/`;
  const batches = store.listBuilds ? store.listBuilds(prefix, signal) : (async function* () { yield await store.list(prefix, signal); })();
  for await (const objects of batches) {
    const groups = new Map<string, typeof objects>();
    for (const object of objects) {
      const [id = '', ...rest] = object.key.slice(prefix.length).split('/');
      const part = object.key.endsWith('.pmtiles') ? 'raster' : rest.length > 1 ? rest[0]! : 'root';
      const side = retainedIds.has(id) ? builds.retained : builds.unreferenced;
      add(side, object.size); side.parts[part] = (side.parts[part] ?? 0) + (object.size ?? 0);
      const group = groups.get(id) ?? []; group.push(object); groups.set(id, group);
    }
    for (const [id, group] of groups) {
      if (safeId(id) && cleanupEligible(id, group, retainedIds, cutoff)) for (const object of group) add(builds.cleanupEligible, object.size);
    }
  }
  const root = `series/v1/${model}/`, kept = pointer ? seriesKept(pointer, pointer.latestBuildId) : new Set<string>();
  const copies = new Map<string, Bytes & { indexed: boolean }>();
  for (const object of await store.list(root, signal)) {
    const id = object.key.slice(root.length).split('/')[0]!, copy = copies.get(id) ?? { ...empty(), indexed: false };
    add(copy, object.size); copy.indexed ||= object.key.endsWith('/index.json'); copies.set(id, copy);
  }
  const removable = { ...empty(), builds: 0, unindexed: 0 };
  for (const [id, copy] of copies) {
    if (kept.has(id)) continue;
    removable.builds++; removable.objects += copy.objects; removable.bytes += copy.bytes; if (!copy.indexed) removable.unindexed++;
  }
  return { model, observedAt: new Date(now).toISOString(), latestBuildId: pointer?.latestBuildId ?? null, builds,
    series: { kept: [...copies].filter(([id]) => kept.has(id)).map(([buildId, copy]) => ({ buildId, ...copy })), removable } };
}

/** The report as a Markdown table for a job summary, in GiB. */
export function storageSummary(report: StorageReport): string {
  const gib = (bytes: number) => (bytes / 2 ** 30).toFixed(2), { builds, series } = report;
  const rows: [string, number, number][] = [
    ...Object.entries(builds.retained.parts).sort().map(([part, bytes]) => [`Retained builds: ${part}`, NaN, bytes] as [string, number, number]),
    ['Retained builds', builds.retained.objects, builds.retained.bytes], ['Unreferenced builds', builds.unreferenced.objects, builds.unreferenced.bytes],
    ['Cleanup would delete', builds.cleanupEligible.objects, builds.cleanupEligible.bytes],
    ...series.kept.map(copy => [`Series copy kept${copy.indexed ? '' : ', unfinished'}`, copy.objects, copy.bytes] as [string, number, number]),
    [`Series run would delete (${series.removable.builds} copies, ${series.removable.unindexed} unfinished)`, series.removable.objects, series.removable.bytes]
  ];
  return [`### Storage, ${report.model}, ${report.observedAt}`, '', '| | Objects | GiB |', '| --- | ---: | ---: |',
    ...rows.map(([label, objects, bytes]) => `| ${label} | ${Number.isNaN(objects) ? '' : objects} | ${gib(bytes)} |`), ''].join('\n');
}
