// Published airspace vector tiles. The publisher and readers share bounds, units and legacy encodings.
import { METRES_PER_FOOT } from './units.js';

export const AIRSPACE_PRODUCTION_TAG_RE = /^airspace-(\d{4}-\d{2}-\d{2})-\d+$/;
export const AIRSPACE_MAX_STALE_DAYS = 21;

export const AIRSPACE_KINDS = ['ctl', 'radio', 'nogo', 'danger', 'notice'] as const;
export type AirspaceKind = typeof AIRSPACE_KINDS[number];

/** OpenAIP's NZ export files uncontrolled Class G CFZs as Class B and MBZs as Class A under type 0. */
export const nzLegacy = (name: string, cls: string): 'cfz' | 'mbz' | null =>
  cls === 'B' && /^NZC\d.*\bCFZ\b/i.test(name) ? 'cfz'
    : cls === 'A' && /^NZB\d.*\bMBZ\b/i.test(name) ? 'mbz' : null;

/** A vertical limit as published: metres or feet above `GND`/`MSL`, or a flight level (`FL`, datum `STD`). `UNL` is an unlimited ceiling. */
export type AirspaceLimit =
  | { readonly v: number; readonly u: 'm' | 'ft'; readonly d: 'GND' | 'MSL' }
  | { readonly v: number; readonly u: 'FL'; readonly d: 'STD' }
  | { readonly u: 'UNL' };

export const FEET_PER_FL = 100;
// Tile bounds from #369 and #373. Preserve the rounded pressure offsets and temperature factors
// checked against cold/warm profiles in scripts/airspace-source.test.ts.
const FL_FLOOR = { offsetM: 460, scale: 0.92 } as const;
const FL_CEILING = { offsetM: 300, scale: 1.08 } as const;

/** A limit's published number in metres (a flight level at standard pressure), for comparing like datums. */
export function limitMetres(limit: AirspaceLimit): number {
  if (limit.u === 'UNL') return Infinity;
  return limit.u === 'FL' ? limit.v * FEET_PER_FL * METRES_PER_FOOT : limit.u === 'ft' ? limit.v * METRES_PER_FOOT : limit.v;
}

/** True for a limit at the surface: zero above ground, or zero above sea level. */
export const isSurface = (limit: AirspaceLimit) => limit.u !== 'UNL' && limit.u !== 'FL' && limit.v === 0;

/**
 * Lower estimate in metres MSL. AGL assumes sea-level ground. Flight levels assume 960 hPa and ISA −20 °C.
 */
export function floorLowM(limit: AirspaceLimit): number {
  if (limit.u === 'FL') return Math.max(0, (limitMetres(limit) - FL_FLOOR.offsetM) * FL_FLOOR.scale);
  return limitMetres(limit);
}

/**
 * Upper estimate in metres MSL. AGL uses the highest ground under the zone. Flight levels assume 1040 hPa and ISA +20 °C.
 */
export function ceilingHighM(limit: AirspaceLimit, groundM: number): number {
  if (limit.u === 'UNL') return Infinity;
  if (limit.u === 'FL') return (limitMetres(limit) + FL_CEILING.offsetM) * FL_CEILING.scale;
  return limitMetres(limit) + (limit.d === 'GND' ? groundM : 0);
}

/** A limit as published: `3000ft`, `FL95`, `300m AGL`, `SFC`, `UNL`. */
export function limitText(limit: AirspaceLimit): string {
  if (limit.u === 'UNL') return 'UNL';
  if (limit.u === 'FL') return `FL${limit.v}`;
  if (isSurface(limit)) return 'SFC';
  return `${Math.round(limit.v)}${limit.u}${limit.d === 'GND' ? ' AGL' : ''}`;
}

/** What a map label shows: the floor, or `SFC–<ceiling>` for airspace from the ground. */
export function floorText(floor: AirspaceLimit, ceiling: AirspaceLimit): string {
  return isSurface(floor) ? `SFC–${limitText(ceiling)}` : limitText(floor);
}

/** A limit as a tile string, `<v> <unit> <datum>` or `UNL`. */
export const limitKey = (limit: AirspaceLimit) => limit.u === 'UNL' ? 'UNL' : `${limit.v} ${limit.u} ${limit.d}`;
function invalidLimit(): never { throw new Error('Invalid airspace limit'); }

/** Read a published limit. A decoder may reject the whole tile on malformed input. */
export function parseLimitKey(key: string, invalid = invalidLimit): AirspaceLimit {
  if (key === 'UNL') return { u: 'UNL' };
  const [raw, u, d, extra] = key.split(' '), v = Number(raw);
  if (raw && Number.isFinite(v) && v >= 0 && extra === undefined) {
    if (u === 'FL' && d === 'STD') return { v, u, d };
    if ((u === 'm' || u === 'ft') && (d === 'GND' || d === 'MSL')) return { v, u, d };
  }
  return invalid();
}

/** Tile zoom (overzoomed by the map) and extent: one unit is about 38 m at the equator. */
export const TILE_ZOOM = 7, TILE_EXTENT = 8192;
/** Version of this tile contract. Raise it with any change the app reads differently: a release names it in its `tiles-v<n>.tgz`, and the deploy serves only releases of the app's version. */
export const TILE_FORMAT = 2;
/** A tile's number in `tiles.json`, the index of tiles a release holds. */
export const tileKey = (x: number, y: number) => x * 2 ** TILE_ZOOM + y;

/** Properties of a feature in a tile's `area` layer. Limits are `limitKey` strings, read back as published. */
export interface AreaProps {
  /** OpenAIP `_id`. */
  id: string;
  /** OpenAIP equipment type. Absent on v1 and other dashed zones. */
  e?: 5 | 6;
  k: AirspaceKind;
  /** ICAO class letter, or ''. */
  c: string;
  /** Short name (`shortName`) and full name. */
  s: string;
  n: string;
  /** Floor and ceiling (`limitKey`). */
  f: string;
  t: string;
  /** Conservative floor, metres above sea level (`floorLowM`). */
  lo: number;
  /** Radius of the largest circle inside the part, metres: caps the inner band on small parts. */
  r: number;
}

/** Properties of a feature in a tile's `label` layer: a line inset in its area, or a point. `up` 1: the point is a launch and the text goes above its icon. */
export interface LabelProps { k: AirspaceKind; lab: string; lo: number; pri: number; up?: 1 }
