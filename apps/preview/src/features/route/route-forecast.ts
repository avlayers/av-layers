import { routePackReads, routePackValues, type ApiClient, type PinnedBuild, type RoutePackKey, type RouteSampleValues } from '@av/client';
import { gridSpacingM } from '@av/contracts/geometry';
import type { RoutePack } from '@av/contracts/route-pack';
import type { RouteSample } from './route-model';

/** Settled packs kept between edits and hours, beyond those a read in flight needs; each is about 260 KB decoded. */
const CACHE_SIZE = 48;
/** Columns read per hour the route crosses. */
export const PER_FRAME = 32;

/**
 * Route values from route packs: each pack holds a block of the build's grid over one local day, so an edit, a
 * new start hour, the ground-speed pass and the hour row read from memory once its blocks are in. Packs load once per build.
 */
export class RouteForecast {
  private readonly packs = new Map<string, Promise<RoutePack | null>>();
  private readonly loaded = new Map<string, RoutePack>();
  /** Reads in flight per pack key: those packs stay cached. */
  private readonly needed = new Map<string, number>();
  private readonly controller = new AbortController();

  constructor(private readonly api: Pick<ApiClient, 'routePack'>) {}

  /** Two cells of the build's finest grid: closer samples repeat a value. */
  static minSpacingM(build: PinnedBuild): number {
    const spacing = Math.min(...build.manifest.surfaces.map(surface => gridSpacingM(surface.grid)));
    return Number.isFinite(spacing) ? Math.max(1000, 2 * spacing) : 3000;
  }

  /**
   * Values for every sample once their packs settle (null where a pack failed or the sample lies past the run);
   * rejects only on abort. `onPart` gets the values so far and the columns whose packs have all settled; `lost` gets
   * the key of each pack that failed to load for this read (the next read tries it again).
   */
  async read(build: PinnedBuild, samples: readonly RouteSample[], signal: AbortSignal, priority: 'foreground' | 'background' = 'foreground', onPart?: (values: readonly (RouteSampleValues | null)[], done: ReadonlySet<number>) => void, lost?: Set<string>, held?: Set<string>): Promise<(RouteSampleValues | null)[]> {
    const { reads, packs } = routePackReads(build, samples), id = build.manifest.buildId, keys = packs.map(({ key }) => `${id}|${key}`);
    const settled = new Set(packs.flatMap(({ key }, i) => this.loaded.has(keys[i]!) ? [key] : []));
    // The packs this read uses become the most recently used.
    for (const key of keys) { const cached = this.packs.get(key); if (cached && this.loaded.has(key)) { this.packs.delete(key); this.packs.set(key, cached); } }
    for (const key of keys) {
      if (held?.has(key)) continue;
      held?.add(key);
      this.needed.set(key, (this.needed.get(key) ?? 0) + 1);
    }
    try {
      const waits = packs.filter(({ key }) => !settled.has(key) && !(held && lost?.has(key))).map(async ({ key, block, day }) => {
        await this.pack(build, `${id}|${key}`, block, day, priority);
        // A pack that settled without loading failed (a pack this read needs is never evicted meanwhile).
        if (!this.loaded.has(`${id}|${key}`)) lost?.add(key);
        settled.add(key);
        if (!onPart || signal.aborted) return;
        const byKey = this.inMemory(build, packs);
        onPart(reads.map(read => routePackValues(build, read, byKey)), new Set(reads.flatMap((read, i) => !read || read.neighbours.every(n => settled.has(n.pack)) ? [i] : [])));
      });
      if (waits.length) await Promise.race([Promise.all(waits), aborted(signal)]);
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const byKey = this.inMemory(build, packs);
      return reads.map(read => routePackValues(build, read, byKey));
    } finally {
      if (!held) this.release(keys);
    }
  }

  /** A departure row holds the packs it reads until the last candidate finishes or the row closes. */
  release(keys: Iterable<string>): void {
    for (const key of keys) {
      const count = this.needed.get(key)! - 1;
      if (count) this.needed.set(key, count); else this.needed.delete(key);
    }
    this.evict();
  }

  /** Values for `samples` from packs already in memory (null where a pack is not loaded or the sample lies past the run); makes no network requests. */
  readLoaded(build: PinnedBuild, samples: readonly RouteSample[]): (RouteSampleValues | null)[] {
    if (!samples.length) return [];
    const { reads, packs } = routePackReads(build, samples);
    const byKey = this.inMemory(build, packs);
    return reads.map(read => routePackValues(build, read, byKey));
  }

  /**
   * Reads `sample` synchronously if all its packs are already in memory (or known failed in `lost`),
   * returning `{ hit: true, value }`; otherwise `{ hit: false }` so the caller fetches via `read`.
   */
  readIfLoaded(build: PinnedBuild, sample: RouteSample, lost?: ReadonlySet<string>): { hit: true; value: RouteSampleValues | null } | { hit: false } {
    const { reads, packs } = routePackReads(build, [sample]);
    const id = build.manifest.buildId;
    if (packs.some(({ key }) => !this.loaded.has(`${id}|${key}`) && !lost?.has(key))) return { hit: false };
    const byKey = this.inMemory(build, packs);
    return { hit: true, value: routePackValues(build, reads[0]!, byKey) };
  }

  /** Stops every pack in flight; the planner is closing. */
  dispose(): void {
    this.controller.abort();
    this.packs.clear(); this.loaded.clear();
  }

  private inMemory(build: PinnedBuild, packs: readonly RoutePackKey[]): Map<string, RoutePack> {
    const id = build.manifest.buildId;
    return new Map(packs.flatMap(({ key }) => { const pack = this.loaded.get(`${id}|${key}`); return pack ? [[key, pack] as const] : []; }));
  }

  // A pack outlives the read that asked for it: the next edit or hour needs it too.
  private pack(build: PinnedBuild, key: string, block: readonly [number, number], day: number, priority: 'foreground' | 'background'): Promise<RoutePack | null> {
    const cached = this.packs.get(key);
    if (cached) { this.packs.delete(key); this.packs.set(key, cached); return cached; }
    const load = this.api.routePack(build, block, day, this.controller.signal, priority).then(pack => {
      if (this.packs.get(key) === load) this.loaded.set(key, pack);
      return pack;
    }, () => { this.packs.delete(key); return null; });
    this.packs.set(key, load);
    return load;
  }

  /** Drops the least recently used settled packs no read needs, down to `CACHE_SIZE`. */
  private evict(): void {
    let excess = this.loaded.size - CACHE_SIZE;
    for (const key of this.packs.keys()) {
      if (excess <= 0) break;
      if (!this.loaded.has(key) || this.needed.has(key)) continue;
      this.packs.delete(key); this.loaded.delete(key); excess--;
    }
  }
}

/** Resolves when `signal` aborts. */
const aborted = (signal: AbortSignal) => new Promise<void>(resolve => {
  if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true });
});
