import type { GeoPoint } from '@av/client';
import { SITE_TILES } from './site-tiles';
import { distanceM, EARTH_RADIUS_M, lonNear, worldY } from '../map/mercator';
import { sameSavedSpot, spotKey, type SavedPlace } from './saved-places';

/** One source's launches in a file written by `pnpm sites:build` (see README); the optional columns are absent where no row has a value. */
interface SiteSection {
  readonly name: readonly string[];
  /** 1e-5° integers, each the difference from the previous row. */
  readonly lat: readonly number[];
  readonly lon: readonly number[];
  /** Tiles: wind directions, see `Site.wind`. */
  readonly wind?: readonly number[];
  /** Tiles: 1 where the wind directions are estimated from terrain. */
  readonly est?: readonly number[];
  /** Tiles: the launch's ParaglidingEarth site number, or 0. */
  readonly ref?: readonly number[];
  /** Tiles: the coastal ridge faces, see `ridgeFaces`. */
  readonly rf?: readonly number[];
  /** Index: row of the file's `regions`, or -1. */
  readonly rg?: readonly number[];
  /** Index: metres above sea level, or 0 where unknown. */
  readonly alt?: readonly number[];
  /** Index: the English name where it differs, else ''. */
  readonly en?: readonly string[];
}

/** The search index: a section per source, the regions their `rg` columns point into, and towns with a launch nearby. */
interface SiteIndex {
  readonly regions?: readonly (readonly [name: string, country: string, english?: string])[];
  readonly places?: SiteSection;
  readonly pge?: SiteSection;
  readonly osm?: SiteSection;
}

/** A tile's launches from every source, as columns. */
interface SiteTile {
  readonly name: readonly string[];
  readonly lat: Float64Array;
  readonly lon: Float64Array;
  readonly wind: Uint16Array;
  readonly est: Uint8Array;
  readonly ref: Uint32Array;
  readonly rf: Uint32Array;
}

export interface Site extends GeoPoint {
  readonly name: string;
  /** From a loaded tile: two bits per compass sector from N clockwise, 2 good and 1 possible; 0 or absent where unknown. */
  readonly wind?: number;
  /** From a loaded tile: `wind` is the slope the launch faces, estimated from terrain. */
  readonly windEstimated?: true;
  /** From a loaded tile: the launch's ParaglidingEarth site number, where it has one. */
  readonly ref?: number;
  /** From a loaded tile: bearings (°) of the coastal ridge faces the launch stands on, where it is one (see `ridge-lift.ts`). */
  readonly faces?: readonly number[];
  /** From the search index: the first-level division (state, canton, département), its English name where that differs, and the ISO 3166-1 alpha-2 country code. */
  readonly region?: string;
  readonly regionEnglish?: string;
  readonly country?: string;
  /** From the search index: metres above sea level. */
  readonly altitude?: number;
  /** From the search index: the English name where it differs. */
  readonly english?: string;
  /** True for a pilot-saved point that is not in the launch catalog. */
  readonly own?: true;
}

/** Tiles are z6 Web Mercator tiles; `pnpm sites:build` writes one file per non-empty tile. */
export const TILE_ZOOM = 6;
const PARAGLIDING_EXCLUDED_NAME = /\b(?:no[\s-]*(?:pg|paragliding|paragliders?)|(?:hg|hang[\s-]*gliding|hang[\s-]*gliders?)[\s-]*only|(?:pg|paragliding|paragliders?)[\s-]*(?:prohibited|banned|forbidden|not[\s-]+allowed))\b/i;

/** Whether a launch title explicitly excludes paragliding (e.g. "(no PG)"). */
export const paraglidingExcludedName = (name: string | null | undefined): boolean => PARAGLIDING_EXCLUDED_NAME.test(name ?? '');
const N = 2 ** TILE_ZOOM;
const PUBLISHED = new Set<number>(SITE_TILES.keys);
const RAD = Math.PI / 180;
/** Tiles one view asks for, nearest the centre first. */
const MAX_TILES = 24;
const RETRY_MS = 60_000;

const tileX = (lon: number) => Math.min(N - 1, Math.floor((lonNear(lon, 0) + 180) / 360 * N));
/** Fractional tile row of `lat`. */
const rowOf = (lat: number): number => worldY(lat, N);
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

/** Face bearings from an `rf` code: 0 for none, else 1 + the bearing (°), plus 361 × (1 + the second bearing) for a knife-edge. */
export function ridgeFaces(code: number): number[] {
  const faces: number[] = [];
  for (let rest = code; rest > 0; rest = Math.floor(rest / 361)) faces.push(rest % 361 - 1);
  return faces;
}

const sound = (section: SiteSection | undefined): section is SiteSection =>
  !!section && Array.isArray(section.name) && section.name.length === section.lat?.length && section.name.length === section.lon?.length
  && section.name.every(name => typeof name === 'string');

/** Calls `row` with each launch of `section` and its coordinates in degrees. */
function eachRow(section: SiteSection, row: (i: number, lat: number, lon: number) => void): void {
  let y = 0, x = 0;
  for (let i = 0; i < section.name.length; i++) { y += section.lat[i]!; x += section.lon[i]!; row(i, y / 1e5, x / 1e5); }
}

function decodeTile(body: Pick<SiteIndex, 'pge' | 'osm'>): SiteTile {
  const sections = [body.pge, body.osm].filter(sound), size = sections.reduce((sum, section) => sum + section.name.length, 0);
  const tile = { name: [] as string[], lat: new Float64Array(size), lon: new Float64Array(size), wind: new Uint16Array(size), est: new Uint8Array(size), ref: new Uint32Array(size), rf: new Uint32Array(size) };
  for (const section of sections) {
    eachRow(section, (i, lat, lon) => {
      const name = section.name[i]!, row = tile.name.push(name) - 1, excluded = paraglidingExcludedName(name);
      tile.lat[row] = lat; tile.lon[row] = lon; tile.wind[row] = excluded ? 0 : section.wind?.[i] ?? 0; tile.est[row] = excluded ? 0 : section.est?.[i] ? 1 : 0; tile.ref[row] = section.ref?.[i] ?? 0; tile.rf[row] = excluded ? 0 : section.rf?.[i] ?? 0;
    });
  }
  return tile;
}

export function decodeIndex(body: SiteIndex): { sites: Site[]; places: Site[] } {
  const sites: Site[] = [], places: Site[] = [], regions = Array.isArray(body.regions) ? body.regions : [];
  const area = (section: SiteSection, i: number) => {
    const [region, country, regionEnglish] = regions[section.rg?.[i] ?? -1] ?? [];
    return { ...(region ? { region } : {}), ...(regionEnglish ? { regionEnglish } : {}), ...(country ? { country } : {}) };
  };
  for (const section of [body.pge, body.osm].filter(sound)) {
    eachRow(section, (i, lat, lon) => {
      const altitude = section.alt?.[i], english = section.en?.[i];
      sites.push({ name: section.name[i]!, lat, lon, ...area(section, i), ...(altitude ? { altitude } : {}), ...(english ? { english } : {}) });
    });
  }
  const towns = body.places;
  if (sound(towns)) eachRow(towns, (i, lat, lon) => places.push({ name: towns.name[i]!, lat, lon, ...area(towns, i) }));
  return { sites, places };
}

const siteAt = (tile: SiteTile, i: number): Site =>
  ({ name: tile.name[i]!, lat: tile.lat[i]!, lon: tile.lon[i]!, ...(tile.wind[i] ? { wind: tile.wind[i] } : {}), ...(tile.wind[i] && tile.est[i] ? { windEstimated: true as const } : {}), ...(tile.ref[i] ? { ref: tile.ref[i] } : {}), ...(tile.rf[i] ? { faces: ridgeFaces(tile.rf[i]!) } : {}) });

function* sitesIn(tile: SiteTile): Generator<Site> {
  for (let i = 0; i < tile.name.length; i++) yield siteAt(tile, i);
}

/**
 * Launches by z6 tile, fetched on demand from `/sites/<version>/<key>.json` (immutable) and kept for the page's life.
 * `nearest` reads only tiles already loaded. `loadWorld` adds every named launch and the towns near them for search.
 */
export class SiteCatalog {
  /** A number is when a failed tile may be asked for again. */
  private readonly tiles = new Map<number, SiteTile | Promise<readonly Site[]> | number>();
  private world: { readonly sites: readonly Site[]; readonly places: readonly Site[] } | null = null;
  private worldLoad: Promise<void> | null = null;
  private saved: readonly Site[] = [];

  constructor(protected readonly fetcher: (url: string) => Promise<unknown>, private readonly now: () => number = Date.now) {}

  /** Updates the pilot's saved places; lookups fall back to them when no catalog launch exists at that spot. */
  setSaved(places: readonly SavedPlace[]): void {
    this.saved = places.map(place => ({
      name: place.name, lat: place.lat, lon: place.lon,
      ...(place.wind && !paraglidingExcludedName(place.name) ? { wind: place.wind, windEstimated: true as const } : {}),
      ...(place.own ? { own: true as const } : {})
    }));
  }

  /** Loads the tiles in `keys` not yet requested, passing each one's launches to `onTile` as it arrives; a failed tile waits a minute before a retry. */
  want(keys: readonly number[], onTile: (sites: Site[]) => void): void {
    for (const key of keys) {
      const known = this.tiles.get(key);
      if (known !== undefined && !(typeof known === 'number' && known <= this.now())) continue;
      // A body that will not decode counts as a failed fetch.
      const pending = this.fetcher(`/sites/${SITE_TILES.version}/${key}.json`).then(body => decodeTile(body as Pick<SiteIndex, 'pge' | 'osm'>)).then(
        tile => { this.tiles.set(key, tile); const list = [...sitesIn(tile)]; onTile(list); return list; },
        () => { this.tiles.set(key, this.now() + RETRY_MS); return [] as Site[]; });
      this.tiles.set(key, pending);
    }
  }

  /** Loads the search index (`index.json`) once; a failed load is retried by the next call. */
  loadWorld(): Promise<void> {
    return this.worldLoad ??= this.fetcher(`/sites/${SITE_TILES.version}/index.json`).then(body => decodeIndex(body as SiteIndex)).then(
      world => { this.world = world; },
      () => { this.worldLoad = null; });
  }

  /** The named launches to search: the world's once loaded (the same array each call), until then the loaded tiles'. */
  named(): readonly Site[] {
    return this.world?.sites ?? [...this.tileSites()].filter(site => site.name);
  }

  /** Whether the search index has arrived. */
  get worldLoaded(): boolean { return this.world !== null; }

  /** Resolves one tile asynchronously, returning its launches (or empty on failure). */
  loadTile(key: number): Promise<readonly Site[]> {
    if (!PUBLISHED.has(key)) return Promise.resolve([]);
    const known = this.tiles.get(key);
    if (known && typeof known === 'object' && 'name' in known) return Promise.resolve([...sitesIn(known)]);
    if (known instanceof Promise) return known;
    if (typeof known === 'number' && known > this.now()) return Promise.resolve([]);
    this.want([key], () => {});
    const started = this.tiles.get(key);
    return started instanceof Promise ? started : Promise.resolve([]);
  }

  /** Towns with a launch nearby, once the search index has loaded. */
  places(): readonly Site[] {
    return this.world?.places ?? [];
  }

  private *tileSites(): Generator<Site> {
    for (const tile of this.tiles.values()) if (tile && typeof tile === 'object' && 'name' in tile) yield* sitesIn(tile);
  }

  /** Every launch of the loaded tiles, plus saved places not already in a loaded tile. */
  *sites(): Generator<Site> {
    const seen = new Set<string>();
    for (const site of this.tileSites()) {
      seen.add(spotKey(site));
      yield site;
    }
    for (const site of this.saved) {
      const key = spotKey(site);
      if (!seen.has(key)) { seen.add(key); yield site; }
    }
  }

  /** The loaded tile launch nearest `point` within `radiusM` metres, or null. */
  private nearestLaunch(point: GeoPoint, radiusM: number): Site | null {
    const latSpan = radiusM / EARTH_RADIUS_M / RAD, cosLat = Math.cos(point.lat * RAD);
    const lonSpan = latSpan / Math.max(cosLat, 0.01);
    let best: Site | null = null, bestD2 = (radiusM / EARTH_RADIUS_M) ** 2;
    for (const key of new Set([-1, 1].flatMap(sy => [-1, 1].map(sx => tileKey(point.lat + sy * latSpan, point.lon + sx * lonSpan))))) {
      const tile = this.tiles.get(key);
      if (!tile || typeof tile !== 'object' || !('name' in tile)) continue;
      for (let i = 0; i < tile.name.length; i++) {
        const dLat = tile.lat[i]! - point.lat;
        if (dLat > latSpan || dLat < -latSpan) continue;
        let dLon = tile.lon[i]! - point.lon;
        if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
        const d2 = (dLat * RAD) ** 2 + (dLon * RAD * cosLat) ** 2;
        if (d2 <= bestD2) { bestD2 = d2; best = siteAt(tile, i); }
      }
    }
    return best;
  }

  /** The saved place nearest `point` within `radiusM` metres, upgraded with catalog launch data if known, or null. */
  nearestSaved(point: GeoPoint, radiusM: number): Site | null {
    let best: Site | null = null, bestD = radiusM;
    for (const site of this.saved) {
      const d = distanceM(point, site);
      if (d <= bestD) { bestD = d; best = site; }
    }
    return best ? this.launchAt(best) ?? best : null;
  }

  /** The loaded launch or saved place nearest `point` within `radiusM` metres, or null. */
  nearest(point: GeoPoint, radiusM: number): Site | null {
    const launch = this.nearestLaunch(point, radiusM);
    const saved = this.nearestSaved(point, radiusM);
    // A catalog row with no name does not take the click from a saved place, or open a blank title.
    if (!launch?.name) return saved;
    if (!saved) return launch;
    return distanceM(point, saved) < distanceM(point, launch) ? saved : launch;
  }

  /**
   * The catalog launch whose coordinates are `point`'s, with what its tile and the search index each know of it, or null.
   * Snapped and searched points carry the catalog's own values.
   */
  launchAt(point: GeoPoint): Site | null {
    const same = (site: Site) => Math.abs(site.lat - point.lat) < 1e-7 && Math.abs(site.lon - point.lon) < 1e-7;
    const near = this.nearestLaunch(point, 0.05), tiled = near && same(near) ? near : null, indexed = this.world?.sites.find(same);
    const name = tiled?.name || indexed?.name;
    // A row with no name is not a launch: a starred point there keeps the name the pilot gave it.
    return name ? { ...indexed, ...tiled, name } as Site : null;
  }

  /** The catalog launch or saved place at `point`, or null. */
  at(point: GeoPoint): Site | null {
    return this.launchAt(point) ?? this.saved.find(site => sameSavedSpot(site, point)) ?? null;
  }
}
