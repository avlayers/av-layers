import { mosaicTexelAt, type FieldMapSource, type FieldMosaic, type PinnedBuild } from '@av/client';
import { normalizeLon, prepareGridGeometry, type Grid } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_VALID } from '@av/contracts/layers';
import { METRES_PER_DEGREE } from '../map/mercator';
import type { ViewportBounds } from './synoptic-sampler';

/** The two cover mosaics hold preparation leases until the selected view changes. */
export interface CloudCover extends ViewportBounds {
  id: string;
  hasClouds: boolean;
  /** Mean, peak and valid share packed low to high. Zero is empty. */
  sample(lat: number, lon: number, low?: boolean): number;
  release(): void;
}

export function coverGrid(build: PinnedBuild): Grid | undefined {
  const m = build.manifest;
  return m.mapData && m.layers.includes('cloud-cover-total') ? m.surfaces?.find(s => s.kind === 'native')?.grid : undefined;
}

function coverView(view: ViewportBounds, width: number): { bounds: [number, number, number, number]; metresPerPixel: number } {
  const { west, south, east, north } = view, span = east - west;
  return {
    bounds: span >= 359.5 ? [-180, south, 180, north] : [normalizeLon(west), south, normalizeLon(east), north],
    metresPerPixel: span * METRES_PER_DEGREE * Math.cos((south + north) * Math.PI / 360) / width
  };
}

/** Fetches a frame's cloud-cover chunks into the shared cache at background priority. */
export async function warmCloudCover(source: Pick<FieldMapSource, 'warm'>, build: PinnedBuild, frame: string,
  view: ViewportBounds, width: number, signal: AbortSignal): Promise<void> {
  const { bounds, metresPerPixel } = coverView(view, width);
  const layers = build.manifest.layers.includes('cloud-cover-low') ? ['cloud-cover-total', 'cloud-cover-low'] : ['cloud-cover-total'];
  await Promise.all(layers.map(layer => source.warm({ build, frame, layer, bounds, metresPerPixel, priority: 'background', signal })));
}

/** A retained frame without a total-cover field falls back to the synoptic sampler. */
export async function loadCloudCover(source: FieldMapSource, grid: Grid, build: PinnedBuild, frame: string,
  view: ViewportBounds, width: number, signal: AbortSignal): Promise<CloudCover | null> {
  const { west, south, east, north } = view;
  const { bounds, metresPerPixel } = coverView(view, width);
  const read = (layer: string) => source.load({ build, frame, layer, bounds, metresPerPixel, priority: 'foreground', signal });
  const [totRes, lowRes] = await Promise.allSettled([
    read('cloud-cover-total'),
    build.manifest.layers.includes('cloud-cover-low') ? read('cloud-cover-low') : Promise.resolve('unavailable' as const)
  ]);
  const free = (res: PromiseSettledResult<FieldMosaic | 'unavailable'>) => { if (res.status === 'fulfilled' && res.value !== 'unavailable') res.value.release(); };
  if (totRes.status === 'rejected' || lowRes.status === 'rejected') {
    free(totRes); free(lowRes);
    throw totRes.status === 'rejected' ? totRes.reason : (lowRes as PromiseRejectedResult).reason;
  }
  const total = totRes.value, lowPart = lowRes.value;
  if (total === 'unavailable') { if (lowPart !== 'unavailable') lowPart.release(); return null; }
  const low: FieldMosaic | undefined = lowPart === 'unavailable' ? undefined : lowPart;
  const release = () => { total.release(); low?.release(); };
  try {
    signal.throwIfAborted();
    const geometry = prepareGridGeometry(grid);
    return {
      ...view, id: [build.manifest.buildId, frame, west, south, east, north, total.stride, low?.stride].join(':'),
      hasClouds: total.flags.some(flag => (flag & STATUS_MASK) === STATUS_VALID && flag >> 2 > 0),
      sample(lat, lon, lower) {
        const field = lower ? low : total;
        if (!field) return 0;
        const i = mosaicTexelAt(field, grid, geometry, lat, normalizeLon(lon));
        const flag = i < 0 ? 0 : field.flags[i]!;
        if ((flag & STATUS_MASK) !== STATUS_VALID || !(flag >> 2)) return 0;
        return field.values[i]! | ((flag >> 2) << 16);
      },
      release
    };
  } catch (error) { release(); throw error; }
}
