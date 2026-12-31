import { lonNear, worldY } from '@av/contracts/geometry';
export { paraglidingExcludedName } from '@av/contracts/site-name';
import type { GeoPoint } from './client-types.ts';

export const SITE_ZOOM = 6;
const SIDE = 2 ** SITE_ZOOM;
export const siteTileKey = (x: number, y: number) => x * SIDE + y;

/** The catalogue wraps longitude at the date line and clamps the polar rows. */
export function siteTileAt(lat: number, lon: number): number {
  const x = Math.min(SIDE - 1, Math.floor((lonNear(lon, 0) + 180) / 360 * SIDE));
  const y = Math.min(SIDE - 1, Math.max(0, Math.floor(worldY(lat, SIDE))));
  return siteTileKey(x, y);
}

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
  /** Tiles: rows that are closed, or not for paragliders. Missing in older files. */
  readonly shut?: readonly number[];
  /** Index: row of the file's `regions`, or -1. */
  readonly rg?: readonly number[];
  /** Metres above sea level, or 0 where unknown. Missing in older tiles. */
  readonly alt?: readonly number[];
  /** Index: the English name where it differs, else ''. */
  readonly en?: readonly string[];
}

/** The search index: a section per source, the regions their `rg` columns point into, and towns with a launch nearby. */
export interface SiteIndex {
  readonly regions?: readonly (readonly [name: string, country: string, english?: string])[];
  readonly places?: SiteSection;
  readonly pge?: SiteSection;
  readonly osm?: SiteSection;
}

export interface Site extends GeoPoint {
  readonly name: string;
  /** From a loaded tile: two bits per compass sector from N clockwise, 2 good and 1 possible; 0 or absent where unknown. */
  readonly wind?: number;
  /** From a loaded tile: `wind` is the slope the launch faces, estimated from terrain. */
  readonly windEstimated?: true;
  /** From a loaded tile: the launch's ParaglidingEarth site number, where it has one. */
  readonly ref?: number;
  /** From the search index: the first-level division (state, canton, département), its English name where that differs, and the ISO 3166-1 alpha-2 country code. */
  readonly region?: string;
  readonly regionEnglish?: string;
  readonly country?: string;
  /** From a loaded tile or the search index: metres above sea level. */
  readonly altitude?: number;
  /** From the search index: the English name where it differs. */
  readonly english?: string;
  /** True for a pilot-saved point that is not in the launch catalog. */
  readonly own?: true;
}

export const validSection = (section: SiteSection | undefined): section is SiteSection =>
  !!section && Array.isArray(section.name) && section.name.length === section.lat?.length && section.name.length === section.lon?.length
  && section.name.every(name => typeof name === 'string');

/** Calls `row` with each launch of `section` and its coordinates in degrees. */
export function eachRow(section: SiteSection, row: (i: number, lat: number, lon: number) => void): void {
  let y = 0, x = 0;
  for (let i = 0; i < section.name.length; i++) { y += section.lat[i]!; x += section.lon[i]!; row(i, y / 1e5, x / 1e5); }
}

/** Closed launches have no wind directions. Files without the `shut` flag do not tell which launches without directions are closed. */
export function isShut({ shut, wind }: SiteSection, i: number): boolean | null {
  if (shut) return shut.includes(i);
  return wind?.[i] ? false : null;
}

export function decodeIndex(body: SiteIndex): { sites: Site[]; places: Site[] } {
  const sites: Site[] = [], places: Site[] = [], regions = Array.isArray(body.regions) ? body.regions : [];
  const area = (section: SiteSection, i: number) => {
    const [region, country, regionEnglish] = regions[section.rg?.[i] ?? -1] ?? [];
    return { ...(region ? { region } : {}), ...(regionEnglish ? { regionEnglish } : {}), ...(country ? { country } : {}) };
  };
  for (const section of [body.pge, body.osm].filter(validSection)) {
    eachRow(section, (i, lat, lon) => {
      const altitude = section.alt?.[i], english = section.en?.[i];
      sites.push({ name: section.name[i]!, lat, lon, ...area(section, i), ...(altitude ? { altitude } : {}), ...(english ? { english } : {}) });
    });
  }
  const towns = body.places;
  if (validSection(towns)) eachRow(towns, (i, lat, lon) => places.push({ name: towns.name[i]!, lat, lon, ...area(towns, i) }));
  return { sites, places };
}

export { fold, prepareSearch, matchSites, countryName, type CountryLabel } from './site-search.ts';
