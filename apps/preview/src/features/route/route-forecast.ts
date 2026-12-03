import { routeSampleValues, ROUTE_SAMPLE_LAYERS, type ApiClient, type PinnedBuild, type RouteSampleValues } from '@av/client';
import { gridSpacingM } from '@av/contracts/geometry';
import { sampleRequests, type RouteSample } from './route-model';

const CACHE_SIZE = 48;

/** Reads route samples from `/samples`, one request per hour and points chunk, cached per request. */
export class RouteForecast {
  private readonly cache = new Map<string, Promise<(RouteSampleValues | null)[]>>();

  constructor(private readonly api: Pick<ApiClient, 'samples'>) {}

  /** The layers of `build` the route reads; fewer on a build that lacks some. */
  static layers(build: PinnedBuild) {
    return ROUTE_SAMPLE_LAYERS.filter(layer => build.manifest.layers.includes(layer));
  }

  /** Points one request may carry on `build` within its value budget. */
  static perRequest(build: PinnedBuild): number {
    return Math.max(1, Math.min(32, Math.floor(build.manifest.descriptors.maxSampleValues / Math.max(1, RouteForecast.layers(build).length))));
  }

  /** Two cells of the build's finest grid: closer samples repeat a value. */
  static minSpacingM(build: PinnedBuild): number {
    const spacing = Math.min(...build.manifest.surfaces.map(surface => gridSpacingM(surface.grid)));
    return Number.isFinite(spacing) ? Math.max(1000, 2 * spacing) : 3000;
  }

  /** Values for every sample (null where its request failed or it lies past the run); rejects only on abort. */
  async read(build: PinnedBuild, samples: readonly RouteSample[], signal: AbortSignal): Promise<(RouteSampleValues | null)[]> {
    const layers = RouteForecast.layers(build), out: (RouteSampleValues | null)[] = samples.map(() => null);
    if (!layers.length) return out;
    await Promise.all(sampleRequests(samples, RouteForecast.perRequest(build)).map(async ({ frame, indices }) => {
      const points = indices.map(i => ({ lat: samples[i]!.lat, lon: samples[i]!.lon }));
      const key = `${build.manifest.buildId}|${frame}|${points.map(p => `${p.lat},${p.lon}`).join(';')}`;
      let request = this.cache.get(key);
      if (!request) {
        // Requests outlive one edit: a quick re-edit back to the same points reuses them.
        request = this.api.samples(build, { points, frames: [frame], layers, priority: 'foreground' })
          .then(response => {
            const values: (RouteSampleValues | null)[] = points.map(() => null);
            for (const { index, sample } of response.points) {
              const hour = sample.frames.find(item => item.id === frame);
              if (hour) values[index] = routeSampleValues(hour);
            }
            return values;
          })
          .catch(() => { this.cache.delete(key); return points.map(() => null); });
        this.cache.set(key, request);
        while (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
      }
      const values = await request;
      if (signal.aborted) return;
      indices.forEach((sampleIndex, i) => { out[sampleIndex] = values[i] ?? null; });
    }));
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    return out;
  }
}
