import { decodeStarReason, STAR_FLAG_STORM, type ApiClient, type FrameSample, type GeoPoint, type PinnedBuild } from '@av/client';
import { gustWindowExcessKmh, STAR_RATING_PARAMETERS } from '@av/soaring';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import { PRECIP_STORM } from '@av/contracts/wind-data';
import type { LayerId } from '@av/contracts/layers';
import type { LiftView } from '../lift-map/lift-map-overlay';
import { spotKey } from './saved-places';

export type LaunchHazard = 'clear' | 'hazard' | 'unknown';
const GUST = 'wind-gust-10m';
const LAYERS = ['star-rating', 'star-rating-reason', GUST, 'precip-rate', 'cape-jkg'] as const;
/**
 * Where the build publishes the storm level, it stands in for CAPE, so five layers keep the batch at its size: the map's
 * bolt at the launch is a hazard, and the level is unknown where rain could make a bolt with no CAPE within reach.
 * Missing CAPE under the bolt's rain reads as the stars read it (`hazard-data-missing` only where its cap binds).
 */
const STORM_LAYERS = ['star-rating', 'star-rating-reason', GUST, 'precip-rate', 'storm-level'] as const;
const layersOf = (build: PinnedBuild) => build.manifest.layers.includes('storm-level') ? STORM_LAYERS : LAYERS;
const SETTLE_MS = 600, RETRY_COOLDOWN_MS = 5_000, MAX_CACHED_SITES = 512;
/**
 * The map gust loads `GUST_SETTLE_MS` after a new hour or view (at once for an hour stepped to after a pause). Launches wait for it `GUST_WAIT_MS` from the hour's wind
 * (the background read goes out once the hour's own loads are done) and at most `GUST_CAP_MS` from the new hour.
 */
const GUST_SETTLE_MS = 250, GUST_WAIT_MS = 2_500, GUST_CAP_MS = 8_000;
/** A launch's hazard and its gust for `launchFit` (km/h less an interval maximum's excess), or no gust where unread. */
type LaunchRead = readonly [LaunchHazard, number?];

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
  /** `av:launches` once per wait or new hour (`hazards.since`): launches in view with wind sectors, and those whose fit is `final`. */
  report(hazards: Pick<SiteHazards, 'since' | 'demotions'>, wind: { frame: string; buildId?: string | null }, inView: (site: GeoPoint) => boolean,
    placed: readonly ((GeoPoint & { wind?: unknown }) | null)[], final: (id: number) => boolean): void;
}

/**
 * A gust of `mps` as the star rating's launch gust, in km/h: an interval-maximum gust (by the build's descriptor) spans
 * the frame's interval, whose excess comes off.
 */
export function launchGustKmh(mps: number, build: PinnedBuild, frame: { intervalStart: string; intervalEnd: string }): number {
  return mps * 3.6 - (build.manifest.descriptors.layers[GUST]?.timeSupport === 'interval-maximum'
    ? gustWindowExcessKmh((Date.parse(frame.intervalEnd) - Date.parse(frame.intervalStart)) / 3_600_000) : 0);
}

function read(frame: FrameSample | undefined, build: PinnedBuild): LaunchRead {
  const gust = frame?.layers[GUST];
  return [hazard(frame, layersOf(build)), gust?.status === 'valid' && gust.value !== null ? launchGustKmh(gust.value, build, frame!) : undefined];
}

function hazard(frame: FrameSample | undefined, layers: readonly LayerId[]): LaunchHazard {
  const stars = frame?.layers['star-rating'], reason = frame?.layers['star-rating-reason'];
  const decoded = reason?.status === 'valid' && reason.value !== null ? decodeStarReason(reason.value) : null;
  const gust = frame?.layers[GUST], rain = frame?.layers['precip-rate'], storm = frame?.layers['storm-level'];
  if (gust?.status === 'valid' && gust.value !== null && gust.value * 3.6 >= STAR_RATING_PARAMETERS.gustHazardKmh
    || rain?.status === 'valid' && rain.value !== null && rain.value >= STAR_RATING_PARAMETERS.rainHazardMmPerHour
    || storm?.status === 'valid' && storm.value !== null && storm.value >= PRECIP_STORM) return 'hazard';
  if (stars?.status === 'hazard' || decoded && (decoded.flags & STAR_FLAG_STORM)) return 'hazard';
  if (decoded?.factor === 'hazard-data-missing' || !layers.every(layer => {
    const value = frame?.layers[layer];
    return value?.status === 'valid' && value.value !== null;
  })) return 'unknown';
  return 'clear';
}

/** Whether `/samples`' gust for launch `id` is above its map read (dev builds count these). */
function demoted(values: ReadonlyMap<string, LaunchRead>, reader: GustReader | null, id: string): boolean {
  const sampled = values.get(id)?.[1], map = reader?.gust(id);
  return sampled !== undefined && map != null && sampled > map;
}

/**
 * Bounded per-view batches for visible launches at the displayed build/hour; unqueried launches stay unevaluated. With a
 * `loadGust`, every placed launch in view also reads its gust from the map (see `GustRead`).
 */
export class SiteHazards {
  private key = '';
  private values = new Map<string, LaunchRead>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private request: AbortController | null = null;
  private asked = '';
  private failed = '';
  private failedUntil = 0;
  private readable = false;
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
  /** Dev builds: `/samples` gusts above their map read. Always 0. */
  declare demotions?: number;

  constructor(private readonly api: Pick<ApiClient, 'samples'>, private readonly changed: () => void, private readonly now: () => number = Date.now,
    private readonly loadGust?: () => Promise<GustReader>) {}

  mark(site: GeoPoint): LaunchHazard { return this.values.get(spotKey(site))?.[0] ?? 'unknown'; }

  /**
   * The launch gust at the displayed build/hour for `launchFit`: `/samples`', else the map's, else null until it is read
   * (or where it reads invalid); undefined where the build has no launch gust to read.
   */
  gust(site: GeoPoint): number | null | undefined {
    if (!this.readable) return undefined;
    const id = spotKey(site);
    return this.values.get(id)?.[1] ?? this.reader?.gust(id) ?? null;
  }

  /** Whether `/samples` has read the launch's gust. */
  sampled(site: GeoPoint): boolean { return this.values.get(spotKey(site))?.[1] !== undefined; }

  /** `gust` reads the map's gust for `reader` while it is given (wind on at z6+, not peeking). */
  update(build: PinnedBuild | null, frame: string | null, sites: readonly GeoPoint[], reader: GustRead | null = null): void {
    const key = build && frame ? `${build.manifest.buildId}|${frame}` : '';
    if (key !== this.key) {
      this.cancel(); this.key = key; this.values.clear(); this.failed = ''; this.failedUntil = 0;
      this.reader?.clear(); this.lone = this.now() - this.since > GUST_SETTLE_MS; this.since = this.now();
    }
    this.readable = !!build && !!frame && layersOf(build).every(layer => build.manifest.layers.includes(layer));
    if (!build || !frame || !this.readable) { this.stopGust(); return; }
    this.readGust(build, frame, reader);
    const layers = layersOf(build);
    const limit = Math.min(MAX_SAMPLE_POINTS, Math.floor(build.manifest.descriptors.maxSampleValues / layers.length));
    const target = sites.slice(0, limit);
    const points = target.filter(point => !this.values.has(spotKey(point)));
    const wanted = points.map(spotKey).join('|');
    if (!points.length || wanted === this.asked || (wanted === this.failed && this.now() < this.failedUntil)) return;
    this.cancelSamples();
    this.asked = wanted;
    this.timer = setTimeout(() => {
      this.timer = null;
      const request = this.request = new AbortController();
      void this.api.samples(build, { points, frames: [frame], layers, priority: 'background', signal: request.signal }).then(response => {
        if (request.signal.aborted || this.key !== key) return;
        for (const point of target) {
          const id = spotKey(point), existing = this.values.get(id);
          if (existing !== undefined) { this.values.delete(id); this.values.set(id, existing); }
        }
        points.forEach((point, index) => {
          const id = spotKey(point);
          this.values.delete(id);
          this.values.set(id, read(response.points.find(item => item.index === index)?.sample.frames.find(item => item.id === frame), build));
          if (import.meta.env.DEV && demoted(this.values, this.reader, id)) this.demotions = (this.demotions ?? 0) + 1;
        });
        while (this.values.size > MAX_CACHED_SITES) {
          const oldest = this.values.keys().next().value;
          if (oldest === undefined) break;
          this.values.delete(oldest);
        }
        if (this.failed === wanted) { this.failed = ''; this.failedUntil = 0; }
        this.changed();
      }, () => { if (!request.signal.aborted && this.key === key) { this.failed = wanted; this.failedUntil = this.now() + RETRY_COOLDOWN_MS; } }).finally(() => {
        if (this.request === request) { this.request = null; this.asked = ''; }
      });
    }, SETTLE_MS);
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
      if (import.meta.env.DEV) for (const site of read.visible) if (demoted(this.values, this.reader, spotKey(site))) this.demotions = (this.demotions ?? 0) + 1;
      if (this.pending) this.settle(); else this.changed();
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
    this.changed();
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
