import { routeSampleValues, ROUTE_SAMPLE_LAYERS, type ApiClient, type PinnedBuild, type RouteSampleValues } from '@av/client';
import { gridSpacingM } from '@av/contracts/geometry';
import { sampleRequests, type RouteSample } from './route-model';

/** The profile's requests and the hour row's, about a day of frames. */
const CACHE_SIZE = 96;

/** Reads route samples from `/samples`, one request per hour and points chunk, cached per request. */
export class RouteForecast {
  private readonly cache = new Map<string, Entry>();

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

  /**
   * Values for every sample (null where its request failed or it lies past the run); rejects only on abort.
   * `onPart` gets the samples filled so far as each request lands.
   */
  async read(build: PinnedBuild, samples: readonly RouteSample[], signal: AbortSignal, priority: 'foreground' | 'background' = 'foreground', onPart?: (values: readonly (RouteSampleValues | null)[], done: ReadonlySet<number>) => void): Promise<(RouteSampleValues | null)[]> {
    const layers = RouteForecast.layers(build), out: (RouteSampleValues | null)[] = samples.map(() => null), done = new Set<number>();
    if (!layers.length) return out;
    await Promise.all(sampleRequests(samples, RouteForecast.perRequest(build)).map(async ({ frame, indices }) => {
      const points = indices.map(i => ({ lat: samples[i]!.lat, lon: samples[i]!.lon }));
      const key = `${build.manifest.buildId}|${frame}|${points.map(p => `${p.lat},${p.lon}`).join(';')}`;
      const entry = this.cache.get(key) ?? this.fetch(key, build, frame, points, layers, priority);
      // A request runs while any read waits on it; the last read to give up aborts it.
      entry.readers += 1;
      const leave = () => { if (--entry.readers === 0 && !entry.settled) { entry.controller.abort(); this.cache.delete(key); } };
      signal.addEventListener('abort', leave, { once: true });
      const values = await Promise.race([entry.values, aborted(signal)]);
      signal.removeEventListener('abort', leave);
      if (!signal.aborted) entry.readers -= 1;
      if (values) indices.forEach((sampleIndex, i) => { out[sampleIndex] = values[i] ?? null; done.add(sampleIndex); });
      if (onPart && !signal.aborted) onPart([...out], done);
    }));
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    return out;
  }

  private fetch(key: string, build: PinnedBuild, frame: string, points: { lat: number; lon: number }[], layers: ReturnType<typeof RouteForecast.layers>, priority: 'foreground' | 'background'): Entry {
    const controller = new AbortController();
    const entry: Entry = { controller, readers: 0, settled: false, values: Promise.resolve([]) };
    entry.values = this.api.samples(build, { points, frames: [frame], layers, priority, signal: controller.signal })
      .then(response => {
        const values: (RouteSampleValues | null)[] = points.map(() => null);
        for (const { index, sample } of response.points) {
          const hour = sample.frames.find(item => item.id === frame);
          if (hour) values[index] = routeSampleValues(hour);
        }
        return values;
      })
      .catch(() => { this.cache.delete(key); return points.map(() => null); })
      .finally(() => { entry.settled = true; });
    this.cache.set(key, entry);
    // Settled requests outlive one edit: a quick re-edit back to the same points reuses them.
    while (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
    return entry;
  }
}

interface Entry {
  readonly controller: AbortController;
  readers: number;
  settled: boolean;
  values: Promise<(RouteSampleValues | null)[]>;
}

/** Resolves null when `signal` aborts. */
const aborted = (signal: AbortSignal) => new Promise<null>(resolve => {
  if (signal.aborted) resolve(null); else signal.addEventListener('abort', () => resolve(null), { once: true });
});
