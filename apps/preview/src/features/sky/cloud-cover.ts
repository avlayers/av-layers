import { mosaicTexelAt, type FieldMapSource, type FieldMosaic, type PinnedBuild, type PreparationBudget, type PreparationLease } from '@av/client';
import { normalizeLon, prepareGridGeometry, type Grid } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_VALID } from '@av/contracts/layers';
import { METRES_PER_DEGREE } from '../map/mercator';
import type { ViewportBounds } from './synoptic-sampler';

/** The two cover mosaics hold preparation leases until the selected view changes. */
export interface CloudCover extends ViewportBounds {
  id: string;
  hasClouds: boolean;
  /** Where the total or low mosaic's texels lie: the same for every hour of a view, build and pyramid level. Empty without that mosaic. */
  layout(low?: boolean): string;
  /** Index of the texel at (`lat`, `lon`) in the total or low mosaic, or -1. */
  texel(lat: number, lon: number, low?: boolean): number;
  /** Mean, peak and valid share of texel `index` packed low to high. Zero is empty, also for -1. */
  at(index: number, low?: boolean): number;
  /** `at(texel(lat, lon, low), low)`. */
  sample(lat: number, lon: number, low?: boolean): number;
  release(): void;
}

const UNSET = -2;

/** Packed cover of output pixel `pixel` at (`lat`, `lon`). */
type CoverReader = (pixel: number, lat: number, lon: number) => number;

/**
 * Texel numbers of each output pixel, kept for the view on screen. Every hour of a view projects its pixels onto the
 * same texels, so hours after the second skip the projection. The first paint of a layout projects as before, so a pan
 * that paints once pays nothing extra; the second fills a table. Tables lease the preparation budget at background
 * priority; without room a reader projects each pixel. All tables go when the view, build or level changes.
 */
export class CoverTexels {
  private readonly tables = new Map<string, { table: Int32Array; lease: PreparationLease | null }>();
  /** Keys painted once without a table. */
  private readonly seen = new Set<string>();
  private view = '';

  constructor(private readonly budget?: PreparationBudget) {}

  /** Bytes the tables hold. */
  get bytes(): number {
    let bytes = 0;
    for (const { table } of this.tables.values()) bytes += table.byteLength;
    return bytes;
  }

  /**
   * Readers of the total and low cover of output pixel `pixel` of a `width` x `height` `kind` raster, at (`lat`, `lon`),
   * for one paint; `withLow` false reads total only. Total and low share a table when their mosaics share a layout.
   */
  readers(cover: CloudCover, kind: string, width: number, height: number, withLow = true): readonly [CoverReader, CoverReader?] {
    const tables = new Map<string, Int32Array | null>();
    // A first paint has no table. Low and total often share the same cell, so project that pixel just once.
    const paired = withLow && cover.layout() && cover.layout() === cover.layout(true);
    let lastPixel = -1, lastIndex = -1;
    const reader = (low: boolean): CoverReader => {
      const layout = cover.layout(low), key = `${kind}:${width}x${height}:${layout}`;
      if (layout && !tables.has(key)) tables.set(key, this.table(key, layout, width * height));
      const table = layout ? tables.get(key) : null;
      if (!table && paired) return (pixel, lat, lon) => {
        if (pixel !== lastPixel) { lastPixel = pixel; lastIndex = cover.texel(lat, lon); }
        return cover.at(lastIndex, low);
      };
      if (!table) return (_pixel, lat, lon) => cover.sample(lat, lon, low);
      return (pixel, lat, lon) => {
        let index = table[pixel]!;
        if (index === UNSET) index = table[pixel] = cover.texel(lat, lon, low);
        return cover.at(index, low);
      };
    };
    return withLow ? [reader(false), reader(true)] : [reader(false)];
  }

  /** Drops every table; returns the bytes it held. */
  release(): number {
    const bytes = this.bytes;
    for (const { lease } of this.tables.values()) lease?.release();
    this.tables.clear();
    this.seen.clear();
    this.view = '';
    return bytes;
  }

  private table(key: string, layout: string, size: number): Int32Array | null {
    const view = layout.slice(0, layout.indexOf('|'));
    if (view !== this.view) { this.release(); this.view = view; }
    const held = this.tables.get(key);
    if (held) return held.table;
    if (!this.seen.has(key)) { this.seen.add(key); return null; }
    const lease = this.budget?.reserve('sky-cloud-texels', size * Int32Array.BYTES_PER_ELEMENT, 'background') ?? null;
    // A reclaimer run by `reserve` may have dropped the tables; the view stays this one.
    this.view = view;
    if (this.budget && !lease) return null;
    const table = new Int32Array(size).fill(UNSET);
    this.tables.set(key, { table, lease });
    return table;
  }
}

export function coverGrid(build: PinnedBuild): Grid | undefined {
  const m = build.manifest;
  return m.mapData && m.layers.includes('cloud-cover-total') ? m.surfaces?.find(s => s.kind === 'native')?.grid : undefined;
}

/** Bounds and resolution of a field read across `view` at `width` texels. */
export function fieldView(view: ViewportBounds, width: number): { bounds: [number, number, number, number]; metresPerPixel: number } {
  const { west, south, east, north } = view, span = east - west;
  return {
    bounds: span >= 359.5 ? [-180, south, 180, north] : [normalizeLon(west), south, normalizeLon(east), north],
    metresPerPixel: span * METRES_PER_DEGREE * Math.cos((south + north) * Math.PI / 360) / width
  };
}

/** Fetches a frame's cloud-cover chunks into the shared cache at background priority. */
export async function warmCloudCover(source: Pick<FieldMapSource, 'warm'>, build: PinnedBuild, frame: string,
  view: ViewportBounds, width: number, signal: AbortSignal): Promise<void> {
  const { bounds, metresPerPixel } = fieldView(view, width);
  const layers = build.manifest.layers.includes('cloud-cover-low') ? ['cloud-cover-total', 'cloud-cover-low'] : ['cloud-cover-total'];
  await Promise.all(layers.map(layer => source.warm({ build, frame, layer, bounds, metresPerPixel, priority: 'background', signal })));
}

/** A retained frame without a total-cover field falls back to the synoptic sampler. */
export async function loadCloudCover(source: FieldMapSource, grid: Grid, build: PinnedBuild, frame: string,
  view: ViewportBounds, width: number, signal: AbortSignal): Promise<CloudCover | null> {
  const { west, south, east, north } = view;
  const { bounds, metresPerPixel } = fieldView(view, width);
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
    const geometry = prepareGridGeometry(grid), place = [build.manifest.buildId, west, south, east, north].join(':');
    const layouts = [total, low].map(field => field ? `${place}|${[field.stride, field.originX, field.originY, field.width, field.height].join(':')}` : '');
    const at = (index: number, lower?: boolean) => {
      const field = lower ? low : total;
      const flag = !field || index < 0 ? 0 : field.flags[index]!;
      if ((flag & STATUS_MASK) !== STATUS_VALID || !(flag >> 2)) return 0;
      return field!.values[index]! | ((flag >> 2) << 16);
    };
    const texel = (lat: number, lon: number, lower?: boolean) => {
      const field = lower ? low : total;
      return field ? mosaicTexelAt(field, grid, geometry, lat, normalizeLon(lon)) : -1;
    };
    return {
      ...view, id: [build.manifest.buildId, frame, west, south, east, north, total.stride, low?.stride].join(':'),
      hasClouds: total.flags.some(flag => (flag & STATUS_MASK) === STATUS_VALID && flag >> 2 > 0),
      layout: lower => layouts[lower ? 1 : 0]!,
      texel, at,
      sample: (lat, lon, lower) => at(texel(lat, lon, lower), lower),
      release
    };
  } catch (error) { release(); throw error; }
}
