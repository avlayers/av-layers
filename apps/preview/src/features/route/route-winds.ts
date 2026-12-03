import type { PinnedBuild } from '@av/client';
import { WindDataCache, WindDataSource } from '@av/client/wind';
import { WIND_HEIGHTS } from '@av/contracts/wind-data';
import type { RouteSample } from './route-model';

/** Wind at one height over one point of the route. */
export interface RouteWind {
  readonly atM: number;
  /** m MSL. */
  readonly heightM: number;
  readonly fromDeg: number;
  readonly mps: number;
}

/** The lowest wind drawn above the ground, m. */
const MIN_AGL_M = 60;
/** Bounds padding, degrees: the wind sampler reads cells either side of a point. */
const PAD_DEG = 0.15;

/**
 * Wind at several heights along the route, from the wind data the map's wind layer draws: one view load per hour the
 * flight crosses, shared with the map through the wind cache, then sampled locally at each height.
 */
export class RouteWinds {
  constructor(private readonly baseUrl: string, private readonly cache: WindDataCache, private readonly fetchImpl: typeof fetch) {}

  /** Winds at `heightsM` (m MSL) over each sample, at the sample's frame; heights within `MIN_AGL_M` of the ground skip. */
  async read(build: PinnedBuild, samples: readonly RouteSample[], groundM: (atM: number) => number, heightsM: readonly number[], signal: AbortSignal): Promise<RouteWind[]> {
    const byFrame = new Map<string, RouteSample[]>();
    for (const sample of samples) if (sample.frame) byFrame.set(sample.frame, [...(byFrame.get(sample.frame) ?? []), sample]);
    const out: RouteWind[] = [];
    // One source a frame, in turn: a source holds one view at a time.
    const source = new WindDataSource(this.baseUrl, { cache: this.cache, fetchImpl: (input, init) => this.fetchImpl(input, { ...init, priority: 'low' } as RequestInit), priority: 'background' });
    try {
      for (const [frame, list] of byFrame) {
        signal.throwIfAborted();
        const lats = list.map(sample => sample.lat), lons = list.map(sample => sample.lon);
        const bounds: [number, number, number, number] = [
          Math.max(-180, Math.min(...lons) - PAD_DEG), Math.max(-90, Math.min(...lats) - PAD_DEG),
          Math.min(180, Math.max(...lons) + PAD_DEG), Math.min(90, Math.max(...lats) + PAD_DEG)
        ];
        if (await source.load({ build, frame, bounds, signal }) !== 'ready') continue;
        for (const sample of list) {
          const ground = groundM(sample.atM);
          if (!Number.isFinite(ground)) continue;
          for (const heightM of heightsM) {
            if (heightM - ground < MIN_AGL_M) continue;
            // A wide view loads the overview, which carries the published heights only.
            let agl = heightM - ground;
            if (!source.hasHeight(agl)) {
              agl = WIND_HEIGHTS.reduce((best, h) => Math.abs(h - agl) < Math.abs(best - agl) ? h : best, WIND_HEIGHTS[0]);
              if (!source.hasHeight(agl)) await source.loadHeight(agl, signal).catch(() => undefined);
            }
            const wind = source.sample(sample.lat, sample.lon, agl);
            if (wind.status !== 'valid' || wind.u === null || wind.v === null) continue;
            const mps = Math.hypot(wind.u, wind.v);
            out.push({ atM: sample.atM, heightM, mps, fromDeg: (Math.atan2(-wind.u, -wind.v) * 180 / Math.PI + 360) % 360 });
          }
        }
      }
    } finally {
      source.dispose();
    }
    return out;
  }
}
