import type { GeoPoint } from '@av/client';
import { SITE_TILES } from './site-tiles';

/** One source's launches in a tile file (written by `pnpm sites:build`, see README). */
interface SiteSection {
  readonly name: readonly string[];
  /** 1e-5° integers, each the difference from the previous row. */
  readonly lat: readonly number[];
  readonly lon: readonly number[];
}

/** A z6 tile's launches from every source, as columns. */
interface SiteTile {
  readonly name: readonly string[];
  readonly lat: Float64Array;
  readonly lon: Float64Array;
}

export interface Site extends GeoPoint { readonly name: string }

/** Tiles are z6 Web Mercator tiles; `pnpm sites:build` writes one file per non-empty tile. */
export const TILE_ZOOM = 6;
const N = 2 ** TILE_ZOOM;
const PUBLISHED = new Set<number>(SITE_TILES.keys);
const EARTH_RADIUS_M = 6_371_008.8;
const RAD = Math.PI / 180;
/** Tiles one view asks for, nearest the centre first. */
const MAX_TILES = 24;
const RETRY_MS = 60_000;

const wrapLon = (lon: number) => ((lon + 180) % 360 + 360) % 360 - 180;
const tileX = (lon: number) => Math.min(N - 1, Math.floor((wrapLon(lon) + 180) / 360 * N));
/** Fractional tile row of `lat`. */
function rowOf(lat: number): number {
  const sin = Math.sin(Math.max(-85, Math.min(85, lat)) * RAD);
  return (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * N;
}
const tileY = (lat: number) => Math.min(N - 1, Math.max(0, Math.floor(rowOf(lat))));

/** The z6 Web Mercator tile holding `lat`, `lon`, as `x * 64 + y`. */
export function tileKey(lat: number, lon: number): number {
  return tileX(lon) * N + tileY(lat);
}

/** Published tiles covering `bounds` padded by half its size on every side, nearest `center` first. */
export function tilesFor(bounds: { west: number; south: number; east: number; north: number }, center: GeoPoint, published: ReadonlySet<number> = PUBLISHED): number[] {
  const x0 = (bounds.west + 180) / 360 * N, x1 = (bounds.east + 180) / 360 * N;
  const y0 = rowOf(bounds.north), y1 = rowOf(bounds.south), padX = (x1 - x0) / 2, padY = (y1 - y0) / 2;
  const cx = tileX(center.lon), cy = tileY(center.lat), keys = new Map<number, number>();
  for (let x = Math.floor(x0 - padX); x <= Math.floor(x1 + padX) && x - Math.floor(x0 - padX) < N; x++) {
    for (let y = Math.max(0, Math.floor(y0 - padY)); y <= Math.min(N - 1, Math.floor(y1 + padY)); y++) {
      const wrapped = ((x % N) + N) % N, key = wrapped * N + y;
      const dx = Math.min(Math.abs(wrapped - cx), N - Math.abs(wrapped - cx));
      if (published.has(key)) keys.set(key, Math.min(keys.get(key) ?? Infinity, dx * dx + (y - cy) ** 2));
    }
  }
  return [...keys].sort((a, b) => a[1] - b[1]).slice(0, MAX_TILES).map(([key]) => key);
}

function decode(body: Partial<Record<string, SiteSection>>): SiteTile {
  const sections = Object.values(body).filter((section): section is SiteSection =>
    !!section && section.name.length === section.lat.length && section.name.length === section.lon.length);
  const size = sections.reduce((sum, section) => sum + section.name.length, 0);
  const name: string[] = [], lat = new Float64Array(size), lon = new Float64Array(size);
  let row = 0;
  for (const section of sections) {
    let y = 0, x = 0;
    for (let i = 0; i < section.name.length; i++, row++) {
      y += section.lat[i]!; x += section.lon[i]!;
      name.push(section.name[i]!); lat[row] = y / 1e5; lon[row] = x / 1e5;
    }
  }
  return { name, lat, lon };
}

function* sitesIn(tile: SiteTile): Generator<Site> {
  for (let i = 0; i < tile.name.length; i++) yield { name: tile.name[i]!, lat: tile.lat[i]!, lon: tile.lon[i]! };
}

/**
 * Launches by z6 tile, fetched on demand from `/sites/<version>/<key>.json` (immutable) and kept for the page's life.
 * Lookups read only tiles already loaded.
 */
export class SiteCatalog {
  /** A number is when a failed tile may be asked for again. */
  private readonly tiles = new Map<number, SiteTile | 'loading' | number>();

  constructor(private readonly fetcher: (url: string) => Promise<unknown>, private readonly now: () => number = Date.now) {}

  /** Loads the tiles in `keys` not yet requested, passing each one's launches to `onTile` as it arrives; a failed tile waits a minute before a retry. */
  want(keys: readonly number[], onTile: (sites: Site[]) => void): void {
    for (const key of keys) {
      const known = this.tiles.get(key);
      if (known !== undefined && !(typeof known === 'number' && known <= this.now())) continue;
      this.tiles.set(key, 'loading');
      this.fetcher(`/sites/${SITE_TILES.version}/${key}.json`).then(
        body => { const tile = decode(body as Partial<Record<string, SiteSection>>); this.tiles.set(key, tile); onTile([...sitesIn(tile)]); },
        () => { this.tiles.set(key, this.now() + RETRY_MS); });
    }
  }

  /** Every loaded launch. */
  *sites(): Generator<Site> {
    for (const tile of this.tiles.values()) if (typeof tile === 'object') yield* sitesIn(tile);
  }

  /** The loaded launch nearest `point` within `radiusM` metres (equirectangular, longitude wrapped), or null. */
  nearest(point: GeoPoint, radiusM: number): Site | null {
    const latSpan = radiusM / EARTH_RADIUS_M / RAD, cosLat = Math.cos(point.lat * RAD);
    const lonSpan = latSpan / Math.max(cosLat, 0.01);
    let best: Site | null = null, bestD2 = (radiusM / EARTH_RADIUS_M) ** 2;
    for (const key of new Set([-1, 1].flatMap(sy => [-1, 1].map(sx => tileKey(point.lat + sy * latSpan, point.lon + sx * lonSpan))))) {
      const tile = this.tiles.get(key);
      if (typeof tile !== 'object') continue;
      for (let i = 0; i < tile.name.length; i++) {
        const dLat = tile.lat[i]! - point.lat;
        if (dLat > latSpan || dLat < -latSpan) continue;
        let dLon = tile.lon[i]! - point.lon;
        if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
        const d2 = (dLat * RAD) ** 2 + (dLon * RAD * cosLat) ** 2;
        if (d2 <= bestD2) { bestD2 = d2; best = { name: tile.name[i]!, lat: tile.lat[i]!, lon: tile.lon[i]! }; }
      }
    }
    return best;
  }

  /** The loaded launch whose coordinates are `point`'s, or null. Snapped points carry the catalog's own values. */
  at(point: GeoPoint): Site | null {
    const site = this.nearest(point, 0.05);
    return site && Math.abs(site.lat - point.lat) < 1e-7 && Math.abs(site.lon - point.lon) < 1e-7 ? site : null;
  }
}
