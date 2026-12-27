import { FieldMapSource, sampleFieldMosaic, windFromComponents, type PinnedBuild } from '@av/client';
import { WindDataCache, WindDataSource, type WindReference } from '@av/client/wind';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { OVERVIEW_TERRAIN_FIELD, WIND_HEIGHTS, WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';
import { lonNear } from '../map/mercator';
import { unwrapped, type RouteSample } from '@av/client/route/model';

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
 * Wind at several heights along the route, from the wind overview the map publishes for every hour (one small
 * chunk per published height, shared with the map through the wind cache): every hour the flight crosses loads at
 * once, and each height reads between the two published heights around it.
 */
export class RouteWinds {
  constructor(private readonly baseUrl: string, private readonly cache: WindDataCache, private readonly fetchImpl: typeof fetch) {}

  /** Winds at `heightsM` (m MSL) over each sample, at the sample's frame; heights within `MIN_AGL_M` of the ground skip. */
  async read(build: PinnedBuild, samples: readonly RouteSample[], groundM: (atM: number) => number, heightsM: readonly number[], signal: AbortSignal): Promise<RouteWind[]> {
    const byFrame = new Map<string, RouteSample[]>();
    for (const sample of samples) if (sample.frame) byFrame.set(sample.frame, [...(byFrame.get(sample.frame) ?? []), sample]);
    // An hour that fails draws no barbs; the others still do.
    const parts = await Promise.all([...byFrame].map(([frame, list]) => this.frame(build, frame, list, groundM, heightsM, signal).catch(() => [])));
    signal.throwIfAborted();
    return parts.flat();
  }

  private async frame(build: PinnedBuild, frame: string, list: readonly RouteSample[], groundM: (atM: number) => number, heightsM: readonly number[], signal: AbortSignal): Promise<RouteWind[]> {
    // A source holds one view: one per hour, so the hours load side by side.
    const source = new WindDataSource(this.baseUrl, { cache: this.cache, fetchImpl: (input, init) => this.fetchImpl(input, { ...init, priority: 'low' } as RequestInit), priority: 'background' });
    try {
      // Across ±180° the box wraps (west > east) instead of spanning the globe.
      const lats = list.map(sample => sample.lat), lons = unwrapped(list).map(sample => sample.lon);
      const bounds: [number, number, number, number] = [
        lonNear(Math.min(...lons) - PAD_DEG, 0), Math.max(-90, Math.min(...lats) - PAD_DEG),
        lonNear(Math.max(...lons) + PAD_DEG, 0), Math.min(90, Math.max(...lats) + PAD_DEG)
      ];
      const firstMsl = heightsM.find(h => Number.isFinite(h) && h >= WIND_MSL_HEIGHTS[0]);
      const initialHeight = firstMsl !== undefined ? (bracket(firstMsl, WIND_MSL_HEIGHTS)?.low ?? WIND_MSL_HEIGHTS[0]) : WIND_HEIGHTS[0];
      if (await source.load({ build, frame, bounds, signal, overview: true, height: initialHeight, reference: firstMsl !== undefined ? 'msl' : 'agl' }) !== 'ready') return [];
      const useMslModes = (source.frameVersion ?? 0) >= 6;
      const terrain = useMslModes ? null : await this.loadOverviewTerrain(build, frame, bounds, source.overviewStride, signal);
      try {
        type HeightStep = 'surface' | number;
        const reads = list.flatMap(sample => {
          const ground = groundM(sample.atM);
          if (!Number.isFinite(ground)) return [];
          if (useMslModes) {
            const floor = ground + 10;
            return heightsM.flatMap(heightM => {
              if (heightM - ground < MIN_AGL_M) return [];
              if (heightM < WIND_MSL_HEIGHTS[0]) {
                const t = Math.max(0, Math.min(1, (heightM - floor) / Math.max(1, WIND_MSL_HEIGHTS[0] - floor)));
                return [{ sample, heightM, low: 'surface' as HeightStep, high: WIND_MSL_HEIGHTS[0] as HeightStep, t, reference: 'msl' as WindReference }];
              }
              const at = bracket(heightM, WIND_MSL_HEIGHTS);
              if (!at) return [];
              if (at.low <= floor) {
                const t = Math.max(0, Math.min(1, (heightM - floor) / Math.max(1, at.high - floor)));
                return [{ sample, heightM, low: 'surface' as HeightStep, high: at.high as HeightStep, t, reference: 'msl' as WindReference }];
              }
              return [{ sample, heightM, ...at, reference: 'msl' as WindReference }];
            });
          }
          // Retained v4/v5 overview `WIND_HEIGHTS` are indexed above overview terrain; builds without it fall back to fine ground.
          const datum = terrain?.at(sample.lat, sample.lon) ?? ground;
          return heightsM.flatMap(heightM => {
            const at = heightM - ground >= MIN_AGL_M ? bracket(heightM - datum) : null;
            return at ? [{ sample, heightM, ...at, reference: 'agl' as WindReference }] : [];
          });
        });
        // One pair of heights at a time, sampled as soon as both are in: a source frees older heights for the newest.
        const pairs = new Map<string, typeof reads>();
        for (const read of reads) { const key = `${read.reference}:${read.low}/${read.high}`; pairs.set(key, [...(pairs.get(key) ?? []), read]); }
        const out: RouteWind[] = [];
        for (const pair of pairs.values()) {
          const { low, high, reference } = pair[0]!;
          const lowRef: WindReference = low === 'surface' ? 'agl' : reference;
          const highRef: WindReference = high === 'surface' ? 'agl' : reference;
          if (!source.hasHeight(low, lowRef)) await source.loadHeight(low, signal, true, lowRef).catch(() => undefined);
          source.trimHeights(low, high, lowRef, highRef);
          if (high !== low && !source.hasHeight(high, highRef)) await source.loadHeight(high, signal, false, highRef).catch(() => undefined);
          for (const { sample, heightM, t } of pair) {
            let a = source.sample(sample.lat, sample.lon, low, low === 'surface' ? 'agl' : reference);
            const b = source.sample(sample.lat, sample.lon, high, high === 'surface' ? 'agl' : reference);
            let frac = t;
            if (useMslModes && a.status === 'no-lift' && b.status === 'valid' && typeof high === 'number') {
              if (!source.hasHeight('surface', 'agl')) await source.loadHeight('surface', signal, false, 'agl').catch(() => undefined);
              a = source.sample(sample.lat, sample.lon, 'surface', 'agl');
              const floor = groundM(sample.atM) + 10;
              frac = Math.max(0, Math.min(1, (heightM - floor) / Math.max(1, high - floor)));
            }
            if (a.status !== 'valid' || a.u === null || a.v === null || b.status !== 'valid' || b.u === null || b.v === null) continue;
            const wind = windFromComponents(a.u + (b.u - a.u) * frac, a.v + (b.v - a.v) * frac);
            out.push({ atM: sample.atM, heightM, mps: wind.speedMps!, fromDeg: wind.directionDeg ?? 0 });
          }
        }
        return out;
      } finally {
        terrain?.release();
      }
    } finally {
      source.dispose();
    }
  }

  private async loadOverviewTerrain(build: PinnedBuild, frame: string, bounds: [number, number, number, number], stride: number | null, signal: AbortSignal): Promise<{ at(lat: number, lon: number): number | null; release(): void } | null> {
    if (stride === null) return null;
    const native = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid;
    if (!native) return null;
    const fields = new FieldMapSource({ baseUrl: this.baseUrl, cache: this.cache, fetchImpl: (input, init) => this.fetchImpl(input, { ...init, priority: 'low' } as RequestInit) });
    try {
      const cellM = native.kind === 'lambert-conformal' ? Math.abs(native.dxM) : Math.abs(native.dy) * 111_320;
      const mosaic = await fields.load({ build, frame, bounds, layer: OVERVIEW_TERRAIN_FIELD, metresPerPixel: Math.max(1, cellM * stride / 2), priority: 'background', signal }).catch(() => {
        signal.throwIfAborted();
        return 'unavailable' as const;
      });
      if (mosaic === 'unavailable') return null;
      const geometry = prepareGridGeometry(native);
      return { at: (lat, lon) => sampleFieldMosaic(mosaic, native, geometry, lat, lon), release: () => mosaic.release() };
    } finally {
      fields.dispose();
    }
  }
}

/** The published heights around `value` (m) on `ladder` and how far between them it lies; null below the lowest or above the highest. @internal */
export function bracket(value: number, ladder: readonly number[] = WIND_HEIGHTS): { low: number; high: number; t: number } | null {
  if (!Number.isFinite(value) || value < ladder[0]!) return null;
  const above = ladder.findIndex(height => height >= value);
  if (above < 0) return null;
  if (above === 0) return { low: ladder[0]!, high: ladder[0]!, t: 0 };
  const low = ladder[above - 1]!, high = ladder[above]!;
  return { low, high, t: (value - low) / (high - low) };
}
