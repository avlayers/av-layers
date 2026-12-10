import { decodeStarReason, STAR_FLAG_STORM, type ApiClient, type FrameSample, type GeoPoint, type PinnedBuild } from '@av/client';
import { gustWindowExcessKmh, STAR_RATING_PARAMETERS } from '@av/soaring';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import { viewCovers, type LiftView } from '../lift-map/lift-map-overlay';
import { spotKey } from './saved-places';

export type LaunchHazard = 'clear' | 'hazard' | 'unknown';
const GUST = 'wind-gust-10m';
const LAYERS = ['star-rating', 'star-rating-reason', GUST, 'precip-rate', 'cape-jkg'] as const;
const SETTLE_MS = 600, RETRY_COOLDOWN_MS = 5_000, MAX_CACHED_SITES = 512;
/**
 * The map gust loads `GUST_SETTLE_MS` after a new hour or view. Launches wait for it `GUST_WAIT_MS` from the hour's wind
 * (the background read goes out once the hour's own loads are done) and at most `GUST_CAP_MS` from the new hour.
 */
const GUST_SETTLE_MS = 250, GUST_WAIT_MS = 2_500, GUST_CAP_MS = 8_000;
/** A launch's hazard and its gust for `launchFit` (km/h less an interval maximum's excess), or no gust where unread. */
type LaunchRead = readonly [LaunchHazard, number?];

/** Map reads of the launch gust for `sites` (by `spotKey`) in `view`; 'unavailable' where the hour has no gust field. */
export type GustLoader = (build: PinnedBuild, frame: string, view: LiftView, sites: readonly GeoPoint[], signal: AbortSignal) => Promise<ReadonlyMap<string, number> | 'unavailable'>;
/** What the map gust is read for: the view, the placed launches, and whether the map holds the hour's wind. */
interface GustRead { readonly view: LiftView; readonly sites: readonly GeoPoint[]; readonly wind: boolean }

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
  return [hazard(frame), gust?.status === 'valid' && gust.value !== null ? launchGustKmh(gust.value, build, frame!) : undefined];
}

function hazard(frame: FrameSample | undefined): LaunchHazard {
  const stars = frame?.layers['star-rating'], reason = frame?.layers['star-rating-reason'];
  const decoded = reason?.status === 'valid' && reason.value !== null ? decodeStarReason(reason.value) : null;
  const gust = frame?.layers[GUST], rain = frame?.layers['precip-rate'];
  if (gust?.status === 'valid' && gust.value !== null && gust.value * 3.6 >= STAR_RATING_PARAMETERS.gustHazardKmh
    || rain?.status === 'valid' && rain.value !== null && rain.value >= STAR_RATING_PARAMETERS.rainHazardMmPerHour) return 'hazard';
  if (stars?.status === 'hazard' || decoded && (decoded.flags & STAR_FLAG_STORM)) return 'hazard';
  if (decoded?.factor === 'hazard-data-missing' || !LAYERS.every(layer => {
    const value = frame?.layers[layer];
    return value?.status === 'valid' && value.value !== null;
  })) return 'unknown';
  return 'clear';
}

/** Whether `/samples`' gust for launch `id` is above its map read (dev builds count these). */
function demoted(values: ReadonlyMap<string, LaunchRead>, gusts: ReadonlyMap<string, number | null>, id: string): boolean {
  const sampled = values.get(id)?.[1], map = gusts.get(id);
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
  /** Map reads of the launch gust at `key`: the upper value in km/h, or null where the map gives none. */
  private readonly gusts = new Map<string, number | null>();
  private gustView: LiftView | null = null;
  private gustRequest: AbortController | null = null;
  private gustTimer: ReturnType<typeof setTimeout> | null = null;
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  private capTimer: ReturnType<typeof setTimeout> | null = null;
  private loader: Promise<GustLoader> | null = null;
  /** The build whose last map read found no gust field: its hours do not wait for one. */
  private gustless = '';
  /** Launches wait for the map gust: from a new hour, or the reader starting without reads, until it lands, fails or times out. */
  pending = false;
  /** Counts each new hour or wait, and when it began (ms). */
  episode = 0;
  since = 0;
  /** Dev builds: `/samples` gusts above their map read. Always 0. */
  demotions = 0;

  constructor(private readonly api: Pick<ApiClient, 'samples'>, private readonly changed: () => void, private readonly now: () => number = Date.now,
    private readonly loadGust?: () => Promise<GustLoader>) {}

  mark(site: GeoPoint): LaunchHazard { return this.values.get(spotKey(site))?.[0] ?? 'unknown'; }

  /**
   * The launch gust at the displayed build/hour for `launchFit`: `/samples`', else the map's, else null until it is read
   * (or where it reads invalid); undefined where the build has no launch gust to read.
   */
  gust(site: GeoPoint): number | null | undefined {
    if (!this.readable) return undefined;
    const id = spotKey(site);
    return this.values.get(id)?.[1] ?? this.gusts.get(id) ?? null;
  }

  /** Whether `/samples` has read the launch's gust. */
  sampled(site: GeoPoint): boolean { return this.values.get(spotKey(site))?.[1] !== undefined; }

  /** `gust` reads the map's gust for `reader` while it is given (wind on at z6+, not peeking). */
  update(build: PinnedBuild | null, frame: string | null, sites: readonly GeoPoint[], reader: GustRead | null = null): void {
    const key = build && frame ? `${build.manifest.buildId}|${frame}` : '';
    if (key !== this.key) {
      this.cancel(); this.key = key; this.values.clear(); this.failed = ''; this.failedUntil = 0;
      this.gusts.clear(); this.gustView = null; this.episode++; this.since = this.now();
    }
    this.readable = !!build && !!frame && LAYERS.every(layer => build.manifest.layers.includes(layer));
    if (!build || !frame || !this.readable) { this.stopGust(); return; }
    this.readGust(build, frame, sites, reader);
    const limit = Math.min(MAX_SAMPLE_POINTS, Math.floor(build.manifest.descriptors.maxSampleValues / LAYERS.length));
    const target = sites.slice(0, limit);
    const points = target.filter(point => !this.values.has(spotKey(point)));
    const wanted = points.map(spotKey).join('|');
    if (!points.length || wanted === this.asked || (wanted === this.failed && this.now() < this.failedUntil)) return;
    this.cancelSamples();
    this.asked = wanted;
    this.timer = setTimeout(() => {
      this.timer = null;
      const request = this.request = new AbortController();
      void this.api.samples(build, { points, frames: [frame], layers: LAYERS, priority: 'background', signal: request.signal }).then(response => {
        if (request.signal.aborted || this.key !== key) return;
        for (const point of target) {
          const id = spotKey(point), existing = this.values.get(id);
          if (existing !== undefined) { this.values.delete(id); this.values.set(id, existing); }
        }
        points.forEach((point, index) => {
          const id = spotKey(point);
          this.values.delete(id);
          this.values.set(id, read(response.points.find(item => item.index === index)?.sample.frames.find(item => item.id === frame), build));
          if (import.meta.env.DEV && demoted(this.values, this.gusts, id)) this.demotions++;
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
   * One map read at a time, on a new hour or a view the last one does not cover, or for visible launches it has not read.
   * Its landing refits, which reads again what it missed.
   */
  private readGust(build: PinnedBuild, frame: string, visible: readonly GeoPoint[], read: GustRead | null): void {
    if (!this.loadGust || !read) { this.stopGust(); return; }
    const load = !this.gustRequest && visible.length > 0
      && !(this.gustView && viewCovers(this.gustView, read.view) && visible.every(site => this.gusts.has(spotKey(site))));
    if (load && !this.gusts.size && !this.pending && this.gustless !== build.manifest.buildId) {
      this.pending = true; this.episode++; this.since = this.now();
      this.capTimer = setTimeout(() => this.settle(), GUST_CAP_MS);
    }
    if (read.wind) this.wait();
    if (!load) return;
    const request = this.gustRequest = new AbortController(), { view, sites } = read;
    const landed = (values: ReadonlyMap<string, number> | 'unavailable' | null) => {
      if (request.signal.aborted) return;
      this.gustRequest = null; this.gustView = view;
      if (values === 'unavailable') this.gustless = build.manifest.buildId;
      else if (values) {
        if (this.gustless === build.manifest.buildId) this.gustless = '';
        for (const [id, kmh] of values) { this.gusts.set(id, kmh); if (import.meta.env.DEV && demoted(this.values, this.gusts, id)) this.demotions++; }
      }
      for (const site of visible) if (!this.gusts.has(spotKey(site))) this.gusts.set(spotKey(site), null);
      if (this.pending) this.settle(); else this.changed();
    };
    this.gustTimer = setTimeout(() => {
      this.gustTimer = null;
      this.loader ??= this.loadGust!().catch(error => { this.loader = null; throw error; });
      this.loader.then(load => load(build, frame, view, sites, request.signal)).then(landed, () => landed(null));
    }, GUST_SETTLE_MS);
  }

  /** Starts the wait for a pending read. */
  private wait(): void {
    if (this.pending && this.waitTimer === null) this.waitTimer = setTimeout(() => this.settle(), GUST_WAIT_MS);
  }

  /** Ends the wait, and refits. */
  private settle(): void {
    if (!this.pending) return;
    this.endWait();
    this.changed();
  }

  private endWait(): void {
    this.pending = false;
    if (this.waitTimer !== null) clearTimeout(this.waitTimer);
    if (this.capTimer !== null) clearTimeout(this.capTimer);
    this.waitTimer = this.capTimer = null;
  }

  private stopGust(): void {
    if (this.gustTimer !== null) clearTimeout(this.gustTimer);
    this.gustTimer = null;
    this.gustRequest?.abort(); this.gustRequest = null;
    this.endWait();
  }
}
