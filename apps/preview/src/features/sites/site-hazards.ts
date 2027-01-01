import { assessHour, launchGustKmh, type ApiClient, type FrameSample, type GeoPoint, type HourAssessment, type PinnedBuild } from '@av/client';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import type { LiftView } from '../lift-map/lift-map-overlay';
import { spotKey } from './saved-places';

/**
 * A site's `spotKey`, kept per site object: every hour on screen asks for each placed site's key several times, and building
 * one formats two numbers. Sites are never moved in place (a saved place that changes is a new object).
 */
const keys = new WeakMap<GeoPoint, string>();
const keyOf = (site: GeoPoint): string => {
  let key = keys.get(site);
  if (key === undefined) keys.set(site, key = spotKey(site));
  return key;
};

export type LaunchHazard = 'clear' | 'hazard' | 'unknown';
const GUST = 'wind-gust-10m';
const LAYERS = ['star-rating', 'star-rating-reason', GUST, 'precip-rate', 'cape-jkg'] as const;
/** The reason carries missing hazard inputs, so the storm level can replace CAPE within the five-layer budget. */
const STORM_LAYERS = ['star-rating', 'star-rating-reason', GUST, 'precip-rate', 'storm-level'] as const;
const layersOf = (build: PinnedBuild) => build.manifest.layers.includes('storm-level') ? STORM_LAYERS : LAYERS;
const SETTLE_MS = 600, RETRY_COOLDOWN_MS = 5_000, MAX_CACHED_SITES = 512;
/**
 * The map gust loads `GUST_SETTLE_MS` after a new hour or view (at once for an hour stepped to after a pause). Launches wait for it `GUST_WAIT_MS` from the hour's wind
 * (the background read goes out once the hour's own loads are done) and at most `GUST_CAP_MS` from the new hour.
 */
const GUST_SETTLE_MS = 250, GUST_WAIT_MS = 2_500, GUST_CAP_MS = 8_000;
/** A launch's hazard, its raw published gust for `launchFit` (km/h), and whether a sub-hazard wind/gust caution fired. */
type LaunchRead = readonly [LaunchHazard, number?, boolean?];

/** What the map gust is read for: the view, the placed launches with wind sectors, those in view, and whether the map holds the hour's wind. */
interface GustRead { readonly view: LiftView; readonly sites: readonly GeoPoint[]; readonly visible: readonly GeoPoint[]; readonly wind: boolean }
/** The map's launch gusts at the hour on screen (lazy [launch-gust.ts](launch-gust.ts)), by `spotKey`. */
export interface GustReader {
  /** Whether `read` needs a map read. */
  want(read: GustRead): boolean;
  /** Whether a read holds the marks: the hour has no reads yet and the build may have a gust field. */
  waits(build: PinnedBuild): boolean;
  /** Reads; never rejects. */
  read(build: PinnedBuild, frame: string, read: GustRead, signal: AbortSignal): Promise<void>;
  gust(id: string): number | null | undefined;
  clear(): void;
  /** `av:launches` once per wait or new hour (`hazards.since`): launches in view with wind sectors, split into final, pending, and unsupported. */
  report(hazards: Pick<SiteHazards, 'since' | 'demotions'>, wind: { frame: string; buildId?: string | null }, inView: (site: GeoPoint) => boolean,
    placed: readonly ((GeoPoint & { wind?: unknown }) | null)[], state: (id: number, site: GeoPoint) => 'final' | 'pending' | 'unsupported'): void;
}

function read(frame: FrameSample | undefined, build: PinnedBuild): LaunchRead {
  const gust = frame?.layers[GUST];
  const verdict = frame ? evaluate(frame, build) : { mark: 'unknown' as const, caution: false };
  return [verdict.mark, gust?.status === 'valid' && gust.value !== null ? launchGustKmh(gust.value) : undefined, verdict.caution];
}

/** Maps an `HourAssessment` to the shared 2D/3D launch hazard state (`'clear'`, `'hazard'`, or `'unknown'`) and caution flag. */
export function hourLaunchHazard(hour: HourAssessment | null | undefined): { readonly mark: LaunchHazard; readonly caution: boolean } {
  if (!hour) return { mark: 'unknown', caution: false };
  const caution = (hour.cautions?.length ?? 0) > 0;
  if (hour.status === 'hazard' || hour.hazards.length > 0) return { mark: 'hazard', caution: false };
  if (hour.status !== 'valid' || hour.windChecks === 'unknown' || hour.hazardInputs === 'missing' || hour.missing.length > 0 || hour.factor === 'hazard-data-missing') {
    return { mark: 'unknown', caution };
  }
  return { mark: 'clear', caution };
}

function evaluate(frame: FrameSample, build: PinnedBuild): { readonly mark: LaunchHazard; readonly caution: boolean } {
  const verdict = hourLaunchHazard(assessHour(frame, build));
  if (verdict.mark !== 'clear') return verdict;
  if (!layersOf(build).every(layer => {
    const value = frame.layers[layer];
    return value?.status === 'valid' && Number.isFinite(value.value);
  })) return { mark: 'unknown', caution: verdict.caution };
  return verdict;
}

interface SitePriority {
  readonly selected?: GeoPoint | null;
  readonly saved?: { has(key: string): boolean } | readonly GeoPoint[];
}

function prioritize(sites: readonly GeoPoint[], priority?: SitePriority): readonly GeoPoint[] {
  if (!priority?.selected && !priority?.saved) return sites;
  const selectedKey = priority.selected ? spotKey(priority.selected) : null;
  const saved = !priority.saved ? null : 'has' in priority.saved ? priority.saved : new Set(priority.saved.map(keyOf));
  const selected: GeoPoint[] = [], starred: GeoPoint[] = [], rest: GeoPoint[] = [];
  for (const site of sites) {
    const id = keyOf(site);
    if (selectedKey !== null && id === selectedKey) selected.push(site);
    else if (saved?.has(id)) starred.push(site);
    else rest.push(site);
  }
  return [...selected, ...starred, ...rest];
}

export type SiteSampleApi = Pick<ApiClient, 'samples'> & Partial<Pick<ApiClient, 'isWithdrawn' | 'onWithdrawal'>>;

/**
 * Bounded per-view batches for visible launches at the displayed build/hour; unqueried launches stay unevaluated. With a
 * `loadGust`, every placed launch in view also reads its gust from the map (see `GustRead`).
 */
export class SiteHazards {
  private run = '';
  private key = '';
  private values = new Map<string, LaunchRead>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private request: AbortController | null = null;
  private asked = '';
  private failed = '';
  private failedUntil = 0;
  /** The failed batch a live answer already retried. */
  private retried = '';
  private readable = false;
  private notifyingKey: string | null = null;
  /** The map gust reader, once its chunk has loaded. */
  reader: GustReader | null = null;
  private loader: Promise<GustReader> | null = null;
  /** The hour whose reader chunk failed to load: the next hour tries it again. */
  private chunkless = '';
  /** Whether the hour came after a pause, so its read goes out at once. */
  private lone = false;
  private gustRequest: AbortController | null = null;
  private gustTimer?: ReturnType<typeof setTimeout>;
  private waitTimer?: ReturnType<typeof setTimeout>;
  private capTimer?: ReturnType<typeof setTimeout>;
  /** Launches wait for the map gust: from a new hour, or the reader starting without reads, until it lands, fails or times out. */
  pending = false;
  /** When the new hour or wait began (ms). */
  since = 0;
  /** Dev builds count `/samples` gusts above their map estimate. */
  declare demotions?: number;

  constructor(private readonly api: SiteSampleApi, private readonly changed: () => void, private readonly now: () => number = Date.now,
    private readonly loadGust?: () => Promise<GustReader>) {}

  /** One 512-entry cache across hours. The API receives exact coordinates, while spotKey rounds for saved places. */
  private sampleKey(site: GeoPoint): string { return `${this.key}|${site.lat},${site.lon}`; }

  private demoted(site: GeoPoint): boolean {
    const sampled = this.values.get(this.sampleKey(site))?.[1], map = this.reader?.gust(keyOf(site));
    return sampled !== undefined && map != null && sampled > map;
  }

  private unavailable(build: PinnedBuild): boolean {
    return build.expiresAtMs <= this.now() || !!this.api.isWithdrawn?.(build.manifest.model, build.manifest.buildId);
  }

  private invalidate(): void {
    this.update(null, null, []);
    this.changed();
  }

  mark(site: GeoPoint): LaunchHazard { return this.values.get(this.sampleKey(site))?.[0] ?? 'unknown'; }

  /** Whether a sub-hazard wind or gust caution fired at `site`, capping an otherwise `FIT_ON` launch to `FIT_CROSS`. */
  caution(site: GeoPoint): boolean { return this.values.get(this.sampleKey(site))?.[2] === true; }

  /**
   * The launch gust at the displayed build/hour for `launchFit`: `/samples`', else the map's, else null until it is read
   * (or where it reads invalid); undefined where the build has no launch gust to read.
   */
  gust(site: GeoPoint): number | null | undefined {
    if (!this.readable) return undefined;
    return this.values.get(this.sampleKey(site))?.[1] ?? this.reader?.gust(keyOf(site)) ?? null;
  }

  /** Whether `/samples` has read the launch's gust. */
  sampled(site: GeoPoint): boolean { return this.values.get(this.sampleKey(site))?.[1] !== undefined; }

  /** Whether `/samples` has resolved for `site` at the displayed build/hour. */
  evaluated(site: GeoPoint): boolean { return this.values.has(this.sampleKey(site)); }

  /** Whether the displayed build publishes the hazard and gust layers needed for evaluation. */
  get supported(): boolean { return this.readable; }

  /** Whether a `/samples` batch is scheduled or in flight for the displayed build/hour. */
  get samplesPending(): boolean { return this.timer !== null || this.request !== null; }

  /** `gust` reads the map's gust for `reader` while it is given (wind on at z6+, not peeking). */
  update(build: PinnedBuild | null, frame: string | null, sites: readonly GeoPoint[], reader: GustRead | null = null, priority?: SitePriority): void {
    const layers = build && frame && !this.unavailable(build) ? layersOf(build) : null;
    const run = build && layers && layers.every(layer => build.manifest.layers.includes(layer))
      ? `${build.manifest.model}|${build.manifest.buildId}|${layers.join(',')}` : '';
    this.readable = !!run;
    const key = run && frame || '';
    const changedKey = key !== this.key || run !== this.run;
    if (run !== this.run) { this.run = run; this.values.clear(); this.chunkless = ''; }
    if (changedKey) {
      this.cancel(); this.key = key; this.failed = this.retried = ''; this.failedUntil = 0;
      this.reader?.clear(); this.lone = this.now() - this.since > GUST_SETTLE_MS; this.since = this.now();
    }
    if (!build || !frame || !layers || !this.readable) { this.stopGust(); return; }
    this.readGust(build, frame, reader);
    if (!changedKey && this.notifyingKey === key) return;
    const limit = Math.min(MAX_SAMPLE_POINTS, Math.floor(build.manifest.descriptors.maxSampleValues / layers.length));
    const ordered = prioritize(sites, priority);
    const points: GeoPoint[] = [], seen = new Set<string>();
    for (const point of ordered) {
      if (points.length >= limit || seen.size >= MAX_CACHED_SITES) break;
      const id = this.sampleKey(point);
      if (seen.has(id)) continue;
      seen.add(id);
      const existing = this.values.get(id);
      if (!existing) points.push(point);
      else if (changedKey) { this.values.delete(id); this.values.set(id, existing); }
    }
    const wanted = points.map(point => this.sampleKey(point)).join('|');
    if (wanted && wanted === this.asked) return;
    if (!points.length || (wanted === this.failed && this.now() < this.failedUntil)) { this.cancelSamples(); return; }
    this.cancelSamples();
    this.asked = wanted;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.unavailable(build)) return this.invalidate();
      const request = this.request = new AbortController();
      void this.api.samples(build, { points, frames: [frame], layers, priority: 'background', signal: request.signal }).then(response => {
        if (request.signal.aborted || this.key !== key) return;
        if (this.unavailable(build)) return this.invalidate();
        const keep = Math.max(0, MAX_CACHED_SITES - points.length);
        let touched = 0;
        for (const point of ordered) {
          if (touched >= keep) break;
          const id = this.sampleKey(point), existing = this.values.get(id);
          if (existing !== undefined) { this.values.delete(id); this.values.set(id, existing); touched++; }
        }
        points.forEach((point, index) => {
          const id = this.sampleKey(point);
          this.values.delete(id);
          this.values.set(id, read(response.points.find(item => item.index === index)?.sample.frames.find(item => item.id === frame), build));
          if (import.meta.env.DEV && this.demoted(point)) this.demotions = (this.demotions ?? 0) + 1;
        });
        while (this.values.size > MAX_CACHED_SITES) {
          const oldest = this.values.keys().next().value;
          if (oldest === undefined) break;
          this.values.delete(oldest);
        }
        if (this.failed === wanted) { this.failed = ''; this.failedUntil = 0; }
        if (this.retried === wanted) this.retried = '';
        if (this.request === request) { this.request = null; this.asked = ''; }
        this.notify(key);
      }, () => {
        if (!request.signal.aborted && this.key === key) {
          this.failed = wanted; this.failedUntil = this.now() + RETRY_COOLDOWN_MS;
          if (this.request === request) { this.request = null; this.asked = ''; }
          this.notify(key);
        }
      }).finally(() => {
        if (this.request === request) { this.request = null; this.asked = ''; }
      });
    }, SETTLE_MS);
  }

  /** Lets the failed batch be asked for at the next update; `once` lets each failed batch go once. Whether one had failed. */
  retry(once = false): boolean {
    if (!this.failed || once && this.retried === this.failed) return false;
    this.retried = once ? this.failed : '';
    this.failed = ''; this.failedUntil = 0;
    return true;
  }

  cancel(): void {
    this.cancelSamples(); this.stopGust();
  }

  private cancelSamples(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.request?.abort(); this.request = null; this.asked = '';
  }

  /**
   * One map read at a time, for launches in view it has not read, or for a view the last read does not cover where one
   * reads none. Its landing refits, which reads again what it missed.
   */
  private readGust(build: PinnedBuild, frame: string, read: GustRead | null): void {
    if (!this.loadGust || !read) { this.stopGust(); return; }
    const reader = this.reader, key = this.key;
    const load = !this.gustRequest && (reader ? reader.want(read) : read.visible.length > 0 && this.chunkless !== key);
    if (load && !this.pending && (reader?.waits(build) ?? true)) {
      this.pending = true; this.since = this.now();
      this.capTimer = setTimeout(() => this.settle(), GUST_CAP_MS);
    }
    if (read.wind) this.wait();
    if (!load) return;
    const request = this.gustRequest = new AbortController();
    const landed = () => {
      if (request.signal.aborted) return;
      this.gustRequest = null;
      if (import.meta.env.DEV) for (const site of read.visible) if (this.demoted(site)) this.demotions = (this.demotions ?? 0) + 1;
      if (this.pending) this.settle(); else this.notify(key);
    };
    this.gustTimer = setTimeout(() => {
      this.loader ??= this.loadGust!().catch(error => { this.loader = null; this.chunkless = key; throw error; });
      this.loader.then(reader => (this.reader = reader).read(build, frame, read, request.signal)).then(landed, landed);
    }, this.lone ? 0 : GUST_SETTLE_MS);
    this.lone = false;
  }

  /** Starts the wait for a pending read. */
  private wait(): void {
    if (this.pending) this.waitTimer ??= setTimeout(() => this.settle(), GUST_WAIT_MS);
  }

  /** Ends the wait, and refits. */
  private settle(): void {
    if (!this.pending) return;
    this.endWait();
    this.notify(this.key);
  }

  private notify(key: string): void {
    this.notifyingKey = key;
    try { this.changed(); } finally { this.notifyingKey = null; }
  }

  private endWait(): void {
    this.pending = false;
    clearTimeout(this.waitTimer); clearTimeout(this.capTimer);
    this.waitTimer = undefined;
  }

  private stopGust(): void {
    clearTimeout(this.gustTimer);
    this.gustRequest?.abort(); this.gustRequest = null;
    this.endWait();
  }
}
