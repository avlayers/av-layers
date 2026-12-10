import { decodeStarReason, STAR_FLAG_STORM, type ApiClient, type FrameSample, type GeoPoint, type PinnedBuild } from '@av/client';
import { gustWindowExcessKmh, STAR_RATING_PARAMETERS } from '@av/soaring';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import { spotKey } from './saved-places';

export type LaunchHazard = 'clear' | 'hazard' | 'unknown';
const LAYERS = ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'cape-jkg'] as const;
const SETTLE_MS = 600, RETRY_COOLDOWN_MS = 5_000, MAX_CACHED_SITES = 512;
/** A launch's hazard and its gust for `launchFit` (km/h less an interval maximum's excess), or no gust where unread. */
type LaunchRead = readonly [LaunchHazard, number?];

/**
 * The gust read as the star rating's launch gust: an interval-maximum gust (by the build's descriptor) spans the frame's
 * interval, whose excess comes off.
 */
function read(frame: FrameSample | undefined, maximum: boolean): LaunchRead {
  const gust = frame?.layers['wind-gust-10m'];
  return [hazard(frame), gust?.status === 'valid' && gust.value !== null
    ? gust.value * 3.6 - (maximum ? gustWindowExcessKmh((Date.parse(frame!.intervalEnd) - Date.parse(frame!.intervalStart)) / 3_600_000) : 0) : undefined];
}

function hazard(frame: FrameSample | undefined): LaunchHazard {
  const stars = frame?.layers['star-rating'], reason = frame?.layers['star-rating-reason'];
  const decoded = reason?.status === 'valid' && reason.value !== null ? decodeStarReason(reason.value) : null;
  const gust = frame?.layers['wind-gust-10m'], rain = frame?.layers['precip-rate'];
  if (gust?.status === 'valid' && gust.value !== null && gust.value * 3.6 >= STAR_RATING_PARAMETERS.gustHazardKmh
    || rain?.status === 'valid' && rain.value !== null && rain.value >= STAR_RATING_PARAMETERS.rainHazardMmPerHour) return 'hazard';
  if (stars?.status === 'hazard' || decoded && (decoded.flags & STAR_FLAG_STORM)) return 'hazard';
  if (decoded?.factor === 'hazard-data-missing' || !LAYERS.every(layer => {
    const value = frame?.layers[layer];
    return value?.status === 'valid' && value.value !== null;
  })) return 'unknown';
  return 'clear';
}

/** Bounded per-view batches for visible launches at the displayed build/hour; unqueried launches stay unevaluated. */
export class SiteHazards {
  private key = '';
  private values = new Map<string, LaunchRead>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private request: AbortController | null = null;
  private pending = '';
  private failed = '';
  private failedUntil = 0;
  private readable = false;

  constructor(private readonly api: Pick<ApiClient, 'samples'>, private readonly changed: () => void, private readonly now: () => number = Date.now) {}

  mark(site: GeoPoint): LaunchHazard { return this.values.get(spotKey(site))?.[0] ?? 'unknown'; }

  /**
   * The launch gust at the displayed build/hour for `launchFit`: null until it is read (or where it reads invalid), undefined
   * where the build has no launch gust to read.
   */
  gust(site: GeoPoint): number | null | undefined { return this.readable ? this.values.get(spotKey(site))?.[1] ?? null : undefined; }

  update(build: PinnedBuild | null, frame: string | null, sites: readonly GeoPoint[]): void {
    const key = build && frame ? `${build.manifest.buildId}|${frame}` : '';
    if (key !== this.key) { this.cancel(); this.key = key; this.values.clear(); this.failed = ''; this.failedUntil = 0; }
    this.readable = !!build && !!frame && LAYERS.every(layer => build.manifest.layers.includes(layer));
    if (!build || !frame || !this.readable) return;
    const limit = Math.min(MAX_SAMPLE_POINTS, Math.floor(build.manifest.descriptors.maxSampleValues / LAYERS.length));
    const target = sites.slice(0, limit);
    const points = target.filter(point => !this.values.has(spotKey(point)));
    const wanted = points.map(spotKey).join('|');
    if (!points.length || wanted === this.pending || (wanted === this.failed && this.now() < this.failedUntil)) return;
    this.cancel();
    this.pending = wanted;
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
          this.values.set(id, read(response.points.find(item => item.index === index)?.sample.frames.find(item => item.id === frame),
            build.manifest.descriptors.layers['wind-gust-10m']?.timeSupport === 'interval-maximum'));
        });
        while (this.values.size > MAX_CACHED_SITES) {
          const oldest = this.values.keys().next().value;
          if (oldest === undefined) break;
          this.values.delete(oldest);
        }
        if (this.failed === wanted) { this.failed = ''; this.failedUntil = 0; }
        this.changed();
      }, () => { if (!request.signal.aborted && this.key === key) { this.failed = wanted; this.failedUntil = this.now() + RETRY_COOLDOWN_MS; } }).finally(() => {
        if (this.request === request) { this.request = null; this.pending = ''; }
      });
    }, SETTLE_MS);
  }

  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.request?.abort(); this.request = null; this.pending = '';
  }
}
