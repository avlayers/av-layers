import { routePackReads, routePackValues, type RoutePackKey, type RouteSampleValues } from '../client-route.ts';
import type { ApiClient, RequestDemand } from '../client-api.ts';
import { ForecastCapacityError, type RequestPriority } from '../client-request-scheduler.ts';
import type { PinnedBuild } from '../client-types.ts';
import { gridSpacingM } from '@av/contracts/geometry';
import type { RoutePack } from '@av/contracts/route-pack';
import type { RouteSample } from './model.ts';

/** Settled packs kept between edits and hours, beyond those a read in flight needs. */
const CACHE_SIZE = 48;
const GRID_STEPS = 2, MIN_SPACING_M = 1000, FALLBACK_SPACING_M = 3000;
/** Columns read per hour the route crosses. */
export const PER_FRAME = 32;

interface Pending {
  controller: AbortController;
  demand: RequestDemand;
  promise: Promise<void>;
  failed?: boolean;
}

/** Share route packs between edits, departures, and checks of the cells they cross. */
export class RouteForecast {
  private readonly pending = new Map<string, Pending>();
  private readonly loaded = new Map<string, RoutePack>();
  private readonly needed = new Map<string, number>();
  private releasing = false;
  private disposed = false;
  private revision = 0;

  constructor(private readonly api: Pick<ApiClient, 'routePack'>) {}

  /** Changes whenever the set of packs readable by sensitivity previews changes. */
  get version(): number { return this.revision; }

  /** Two cells of the build's finest grid: closer samples repeat a value. */
  static minSpacingM(build: PinnedBuild): number {
    const spacing = Math.min(...build.manifest.surfaces.map(surface => gridSpacingM(surface.grid)));
    return Number.isFinite(spacing) ? Math.max(MIN_SPACING_M, GRID_STEPS * spacing) : FALLBACK_SPACING_M;
  }

  /**
   * Read all columns, publishing snapshots as their last donors settle. Only abort rejects.
   * A flight or departure row retains its blocks in `held` through its last hazard check.
   */
  async read(
    build: PinnedBuild, samples: readonly RouteSample[], signal: AbortSignal, priority: RequestPriority = 'foreground',
    onPart?: (values: readonly (RouteSampleValues | null)[], done: ReadonlySet<number>) => void,
    lost?: Set<string>, held?: Set<string>, reduce = routePackValues, ahead?: () => readonly RouteSample[]
  ): Promise<(RouteSampleValues | null)[]> {
    signal.throwIfAborted();
    const { reads, packs } = routePackReads(build, samples), id = build.manifest.buildId;
    const keys = held ?? new Set<string>();
    const retain = (pack: RoutePackKey) => {
      const key = `${id}|${pack.key}`;
      if (!keys.has(key)) {
        keys.add(key);
        this.needed.set(key, (this.needed.get(key) ?? 0) + 1);
      }
      return key;
    };
    const missing = new Set<string>(), byKey = new Map<string, RoutePack>();
    const requests = packs.filter(pack => {
      const key = retain(pack);
      if (this.loaded.has(key)) {
        const value = this.loaded.get(key)!;
        this.loaded.delete(key);
        this.loaded.set(key, value);
        byKey.set(pack.key, value);
      } else if (!(held && priority === 'background' && lost?.has(pack.key))) missing.add(pack.key);
      return missing.has(pack.key);
    });
    let wake!: () => void;
    try {
      if (!requests.length) return reads.map(read => reduce(build, read, byKey));
      // An immediate replacement acquires its shared keys before abandoned requests leave the queue.
      const extra = ahead ? routePackReads(build, ahead()).packs.filter(pack => {
        const key = `${id}|${pack.key}`;
        if (keys.has(key)) return false;
        return !this.loaded.has(retain(pack));
      }) : [];
      if (this.releasing) await Promise.resolve();
      signal.throwIfAborted();
      const aborted = new Promise<void>(resolve => { wake = resolve; });
      signal.addEventListener('abort', wake, { once: true });
      const values = reads.map((): RouteSampleValues | null => null), done = new Set<number>();
      const fill = () => {
        const before = done.size;
        reads.forEach((read, i) => {
          if (done.has(i) || read?.neighbours.some(n => missing.has(n.pack))) return;
          values[i] = reduce(build, read, byKey);
          done.add(i);
        });
        if (onPart && done.size > before) onPart(values.slice(), new Set(done));
      };
      const waits = requests.map(async pack => {
        const key = `${id}|${pack.key}`;
        await this.pack(build, key, pack, priority);
        if (signal.aborted) return;
        if (this.loaded.has(key)) byKey.set(pack.key, this.loaded.get(key)!);
        else lost?.add(pack.key);
        missing.delete(pack.key);
        if (onPart || !missing.size) fill();
      });
      // Only warm additional Ground keys. The integrated traverse still chooses and checks every donor.
      for (const pack of extra) void this.pack(build, `${id}|${pack.key}`, pack, priority, true);
      if (onPart && byKey.size) fill();
      await Promise.race([Promise.all(waits), aborted]);
      signal.throwIfAborted();
      return values;
    } finally {
      if (wake) signal.removeEventListener('abort', wake);
      if (!held) this.release(keys);
    }
  }

  release(keys: Iterable<string>): void {
    for (const key of keys) {
      const count = this.needed.get(key)! - 1;
      if (count) this.needed.set(key, count);
      else {
        this.needed.delete(key);
        // Only live requests can transfer to the next edit.
        if (this.pending.get(key)?.failed) this.pending.delete(key);
      }
    }
    this.evict();
    if (!this.pending.size || this.releasing) return;
    this.releasing = true;
    queueMicrotask(() => {
      this.releasing = false;
      for (const [key, request] of this.pending) {
        if (this.needed.has(key)) continue;
        this.pending.delete(key);
        request.controller.abort();
      }
    });
  }

  /** A known failure in `lost` reads as missing data. A miss still needs a pack request. */
  readIfLoaded(build: PinnedBuild, sample: RouteSample, lost?: ReadonlySet<string>, reduce = routePackValues): { hit: true; value: RouteSampleValues | null } | { hit: false } {
    const { reads, packs } = routePackReads(build, [sample]);
    const byKey = new Map<string, RoutePack>();
    for (const { key } of packs) {
      const value = this.loaded.get(`${build.manifest.buildId}|${key}`);
      if (value !== undefined) byKey.set(key, value);
      else if (!lost?.has(key)) return { hit: false };
    }
    return { hit: true, value: reduce(build, reads[0]!, byKey) };
  }

  dispose(): void {
    this.disposed = true;
    for (const request of this.pending.values()) request.controller.abort();
    this.pending.clear();
    if (this.loaded.size) this.revision++;
    this.loaded.clear();
  }

  private async pack(build: PinnedBuild, key: string, pack: RoutePackKey, priority: RequestPriority, warm = false): Promise<void> {
    if (this.disposed || this.loaded.has(key)) return;
    let request = this.pending.get(key);
    if (!request) {
      const controller = new AbortController(), demand: RequestDemand = { priority };
      const promise = this.api.routePack(build, pack.block, pack.day, controller.signal, demand).then(value => {
        if (controller.signal.aborted) return;
        this.loaded.set(key, value);
        this.revision++;
        this.pending.delete(key);
        if (!this.needed.has(key)) this.evict();
      }, error => {
        request!.failed = true;
        // The hazard pass can retry a speculative pack that never entered the full queue.
        if (warm && error instanceof ForecastCapacityError && !controller.signal.aborted) this.pending.delete(key);
      });
      this.pending.set(key, request = { controller, demand, promise });
    } else if (priority === 'foreground' && request.demand.priority === 'background') {
      request.demand.priority = priority;
      request.demand.promote?.();
    }
    // Keep a failed speculative read until its first consumer observes it or the flight closes.
    if (warm) return;
    await request.promise;
    if (this.pending.get(key) === request) this.pending.delete(key);
  }

  private evict(): void {
    for (const key of this.loaded.keys()) {
      if (this.loaded.size <= CACHE_SIZE) break;
      if (this.needed.has(key)) continue;
      this.loaded.delete(key);
      this.revision++;
    }
  }
}
