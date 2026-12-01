import type { GeoPoint } from '@av/client';
import paraglidingEarthUrl from './sites-paraglidingearth.json?url';
import openStreetMapUrl from './sites-openstreetmap.json?url';

/** One committed launch list per source (written by `pnpm sites:build`, see README). */
interface SiteAsset {
  readonly v: 1;
  readonly source: string;
  readonly name: readonly string[];
  /** 1e-5° integers, each the difference from the previous row. */
  readonly lat: readonly number[];
  readonly lon: readonly number[];
}

/** Launches from every source, as columns; row order has no meaning. */
export interface SiteCatalog {
  readonly size: number;
  readonly name: readonly string[];
  readonly lat: Float64Array;
  readonly lon: Float64Array;
}

const SITE_URLS = [paraglidingEarthUrl, openStreetMapUrl];
const EARTH_RADIUS_M = 6_371_008.8;
const RAD = Math.PI / 180;

/** Joins decoded assets; a source that fails to load or decode is left out. */
export function catalogFrom(assets: readonly SiteAsset[]): SiteCatalog {
  const valid = assets.filter(asset => asset.v === 1 && asset.name.length === asset.lat.length && asset.name.length === asset.lon.length);
  const size = valid.reduce((sum, asset) => sum + asset.name.length, 0);
  const name: string[] = [], lat = new Float64Array(size), lon = new Float64Array(size);
  let row = 0;
  for (const asset of valid) {
    let y = 0, x = 0;
    for (let i = 0; i < asset.name.length; i++, row++) {
      y += asset.lat[i]!; x += asset.lon[i]!;
      name.push(asset.name[i]!); lat[row] = y / 1e5; lon[row] = x / 1e5;
    }
  }
  return { size, name, lat, lon };
}

/** Fetches every source in parallel; resolves with what loaded. */
export async function loadSiteCatalog(signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<SiteCatalog> {
  const assets = await Promise.all(SITE_URLS.map(url => fetcher(url, { signal })
    .then(response => response.ok ? response.json() as Promise<SiteAsset> : null)
    .catch(() => null)));
  return catalogFrom(assets.filter((asset): asset is SiteAsset => asset !== null));
}

/** Row of the launch nearest `point` within `radiusM` metres (equirectangular, longitude wrapped), or -1. */
export function nearestSite(catalog: SiteCatalog, point: GeoPoint, radiusM: number): number {
  const latSpan = radiusM / EARTH_RADIUS_M / RAD;
  const cosLat = Math.cos(point.lat * RAD);
  let best = -1, bestD2 = (radiusM / EARTH_RADIUS_M) ** 2;
  for (let i = 0; i < catalog.size; i++) {
    const dLat = catalog.lat[i]! - point.lat;
    if (dLat > latSpan || dLat < -latSpan) continue;
    let dLon = catalog.lon[i]! - point.lon;
    if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
    const d2 = (dLat * RAD) ** 2 + (dLon * RAD * cosLat) ** 2;
    if (d2 <= bestD2) { bestD2 = d2; best = i; }
  }
  return best;
}

/** Row whose coordinates are `point`'s, or -1. Snapped points carry the catalog's own values. */
export function siteAt(catalog: SiteCatalog, point: GeoPoint): number {
  for (let i = 0; i < catalog.size; i++) {
    if (Math.abs(catalog.lat[i]! - point.lat) < 1e-7 && Math.abs(catalog.lon[i]! - point.lon) < 1e-7) return i;
  }
  return -1;
}
