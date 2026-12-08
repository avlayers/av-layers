import { decodeStarReason, STAR_FLAG_STORM, type ApiClient, type FrameSample, type GeoPoint, type PinnedBuild } from '@av/client';
import { STAR_RATING_PARAMETERS } from '@av/soaring';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import { spotKey } from './saved-places';

export type LaunchHazard = 'clear' | 'hazard' | 'unknown';
const LAYERS = ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'cape-jkg'] as const;
const SETTLE_MS = 600;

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

/** One bounded batch for visible launches at the displayed build/hour; unqueried launches stay unevaluated. */
export class SiteHazards {
  private key = '';
  private values = new Map<string, LaunchHazard>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private request: AbortController | null = null;
  private pending = '';
  private failed = '';

  constructor(private readonly api: Pick<ApiClient, 'samples'>, private readonly changed: () => void) {}

  mark(site: GeoPoint): LaunchHazard { return this.values.get(spotKey(site)) ?? 'unknown'; }

  update(build: PinnedBuild | null, frame: string | null, sites: readonly GeoPoint[]): void {
    const key = build && frame ? `${build.manifest.buildId}|${frame}` : '';
    if (key !== this.key) { this.cancel(); this.key = key; this.values.clear(); this.failed = ''; }
    if (!build || !frame || !LAYERS.every(layer => build.manifest.layers.includes(layer))) return;
    const limit = Math.min(MAX_SAMPLE_POINTS, Math.floor(build.manifest.descriptors.maxSampleValues / LAYERS.length));
    const points = sites.slice(0, limit);
    const wanted = points.map(spotKey).join('|');
    if (!points.length || points.every(point => this.values.has(spotKey(point))) || wanted === this.pending || wanted === this.failed) return;
    this.cancel();
    this.pending = wanted;
    this.timer = setTimeout(() => {
      this.timer = null;
      const request = this.request = new AbortController();
      void this.api.samples(build, { points, frames: [frame], layers: LAYERS, priority: 'background', signal: request.signal }).then(response => {
        if (request.signal.aborted || this.key !== key) return;
        this.values = new Map(points.map((point, index) => [spotKey(point), hazard(response.points.find(item => item.index === index)?.sample.frames.find(item => item.id === frame))]));
        this.changed();
      }, () => { if (!request.signal.aborted) this.failed = wanted; }).finally(() => {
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
