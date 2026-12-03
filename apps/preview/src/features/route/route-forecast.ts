import { routePackReads, routePackValues, type ApiClient, type PinnedBuild, type RouteSampleValues } from '@av/client';
import { gridSpacingM } from '@av/contracts/geometry';
import type { RoutePack } from '@av/contracts/route-pack';
import type { RouteSample } from './route-model';

/** Packs kept between edits and hours; each is about 170 KB decoded. */
const CACHE_SIZE = 32;
/** Columns read per hour the route crosses. */
const PER_FRAME = 32;

/**
 * Route values from route packs: each pack holds a block of the build's grid over a day of hours, so an edit, a
 * new start hour or the ground-speed pass reads from memory once its blocks are in. Packs load once per build.
 */
export class RouteForecast {
  private readonly packs = new Map<string, Promise<RoutePack | null>>();
  private readonly loaded = new Map<string, RoutePack>();
  private readonly controller = new AbortController();

  constructor(private readonly api: Pick<ApiClient, 'routePack'>) {}

  /** Columns per hour the route crosses. */
  static readonly perFrame = PER_FRAME;

  /** Two cells of the build's finest grid: closer samples repeat a value. */
  static minSpacingM(build: PinnedBuild): number {
    const spacing = Math.min(...build.manifest.surfaces.map(surface => gridSpacingM(surface.grid)));
    return Number.isFinite(spacing) ? Math.max(1000, 2 * spacing) : 3000;
  }

  /** Values now, from packs already in memory; null where a pack is missing, failed, or the sample lies past the run. */
  values(build: PinnedBuild, samples: readonly RouteSample[]): { values: (RouteSampleValues | null)[]; missing: number } {
    const { reads, packs } = routePackReads(build, samples), id = build.manifest.buildId;
    const byKey = new Map(packs.flatMap(({ key }) => { const pack = this.loaded.get(`${id}|${key}`); return pack ? [[key, pack] as const] : []; }));
    return { values: reads.map(read => routePackValues(read, byKey)), missing: packs.length - byKey.size };
  }

  /**
   * Values for every sample once their packs land (null where a pack failed or the sample lies past the run);
   * rejects only on abort. `onPart` gets the values so far as each pack lands.
   */
  async read(build: PinnedBuild, samples: readonly RouteSample[], signal: AbortSignal, priority: 'foreground' | 'background' = 'foreground', onPart?: (values: readonly (RouteSampleValues | null)[], done: ReadonlySet<number>) => void): Promise<(RouteSampleValues | null)[]> {
    const { packs } = routePackReads(build, samples), id = build.manifest.buildId;
    const waits = packs.filter(({ key }) => !this.loaded.has(`${id}|${key}`)).map(async ({ key, block, chunk }) => {
      await this.pack(build, `${id}|${key}`, block, chunk, priority);
      if (onPart && !signal.aborted) {
        const { values } = this.values(build, samples);
        onPart(values, new Set(values.flatMap((value, i) => value ? [i] : [])));
      }
    });
    if (waits.length) await Promise.race([Promise.all(waits), aborted(signal)]);
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    return this.values(build, samples).values;
  }

  /** Stops every pack in flight; the planner is closing. */
  dispose(): void {
    this.controller.abort();
    this.packs.clear(); this.loaded.clear();
  }

  // A pack outlives the read that asked for it: the next edit or hour needs it too.
  private pack(build: PinnedBuild, key: string, block: readonly [number, number], chunk: number, priority: 'foreground' | 'background'): Promise<RoutePack | null> {
    const cached = this.packs.get(key);
    if (cached) { this.packs.delete(key); this.packs.set(key, cached); return cached; }
    const load = this.api.routePack(build, block, chunk, this.controller.signal, priority).then(pack => {
      if (this.packs.get(key) === load) this.loaded.set(key, pack);
      return pack;
    }, () => { this.packs.delete(key); return null; });
    this.packs.set(key, load);
    while (this.packs.size > CACHE_SIZE) { const oldest = this.packs.keys().next().value!; this.packs.delete(oldest); this.loaded.delete(oldest); }
    return load;
  }
}

/** Resolves when `signal` aborts. */
const aborted = (signal: AbortSignal) => new Promise<void>(resolve => {
  if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true });
});
