// Airspace rules and the tile contract shared by the data build (`scripts/airspace.ts`) and the map and charts.
// Source: openAIP airspace records (https://www.openaip.net, CC BY-NC 4.0). Codes are the OpenAIP API's enums.

import type { ChartAirspace } from '@av/windgram/airspace';

/** How an airspace draws: hard controlled (`ctl`, solid blue; `radio`, dashed blue), hard no-go (`nogo`, solid magenta), caution (`danger`, dashed magenta), `notice` (thin dashed, no tint or label). */
type AirspaceKind = ChartAirspace['kind'] | 'notice';

/** `classed`: controlled unless ICAO class E, F or G. `other`: by class, caution when unclassified. */
type Rule = AirspaceKind | 'drop' | 'classed' | 'other';

/** OpenAIP `type` → code used in short names, the word names carry, and how it draws. Every code is listed: an unknown one fails the build. */
const AIRSPACE_TYPES: Readonly<Record<number, readonly [code: string, word: string, rule: Rule]>> = {
  0: ['', '', 'other'], // Other: mostly classed areas without a type (Canadian TCAs, NZ CTAs)
  1: ['R', 'R', 'nogo'], // Restricted
  2: ['D', 'D', 'danger'], // Danger
  3: ['P', 'P', 'nogo'], // Prohibited
  4: ['CTR', 'CTR', 'ctl'], // any class: US class E surface areas need authorisation too
  5: ['TMZ', 'TMZ', 'radio'],
  6: ['RMZ', 'RMZ', 'radio'],
  7: ['TMA', 'TMA', 'classed'],
  8: ['TRA', 'TRA', 'nogo'],
  9: ['TSA', 'TSA', 'nogo'],
  10: ['FIR', 'FIR', 'drop'],
  11: ['UIR', 'UIR', 'drop'],
  12: ['ADIZ', 'ADIZ', 'drop'],
  13: ['ATZ', 'ATZ', 'ctl'], // any class: UK class G ATZs need permission
  14: ['MATZ', 'MATZ', 'notice'],
  15: ['AWY', 'AWY', 'classed'],
  16: ['MTR', 'MTR', 'danger'], // military training route (US)
  17: ['A', 'ALERT', 'danger'],
  18: ['W', 'WARNING', 'danger'],
  19: ['', 'PROTECTED', 'nogo'],
  20: ['HTZ', 'HTZ', 'radio'],
  21: ['', 'GLIDING', 'notice'],
  22: ['TRP', 'TRP', 'drop'],
  23: ['TIZ', 'TIZ', 'radio'],
  24: ['TIA', 'TIA', 'radio'],
  25: ['MTA', 'MTA', 'danger'],
  26: ['CTA', 'CTA', 'classed'],
  27: ['ACC', 'ACC', 'drop'],
  28: ['', '', 'danger'], // aerial sporting or recreational activity
  29: ['', '', 'nogo'], // low altitude overflight restriction
  30: ['MRT', 'MRT', 'danger'], // military route, often low level (Poland)
  31: ['', '', 'nogo'], // TSA/TRA feeding route
  32: ['', '', 'drop'], // VFR sector
  33: ['FIS', 'FIS', 'drop'],
  34: ['LTA', 'LTA', 'classed'],
  35: ['UTA', 'UTA', 'classed'],
  36: ['MCTR', 'MCTR', 'ctl']
};

/** OpenAIP `icaoClass`: 0–6 are A–G, 8 is unclassified. */
const ICAO_CLASS: Readonly<Record<number, string>> = { 0: 'A', 1: 'B', 2: 'C', 3: 'D', 4: 'E', 5: 'F', 6: 'G', 8: '' };
/** OpenAIP `activity` reserved for hang gliding and paragliding: our pilots' own areas. */
const FREE_FLIGHT_ACTIVITY = 5;
/** OpenAIP `type` for aerial sporting or recreational activity (parachuting, gliding, hang gliding, paragliding). */
const SPORTING_TYPE = 28;

/** OpenAIP's NZ export files uncontrolled Class G CFZs as Class B and MBZs as Class A under type 0. */
export const nzLegacy = (name: string, cls: string): 'cfz' | 'mbz' | null =>
  cls === 'B' && /^NZC\d.*\bCFZ\b/i.test(name) ? 'cfz'
    : cls === 'A' && /^NZB\d.*\bMBZ\b/i.test(name) ? 'mbz' : null;

export function icaoClass(code: number): string {
  const letter = ICAO_CLASS[code];
  if (letter === undefined) throw new Error(`unknown OpenAIP icaoClass ${code}`);
  return letter;
}

/**
 * How an OpenAIP type, class and activity draw, or `drop`. Throws on a type the table doesn't list.
 * Restriction rules (`nogo`, `ctl`, `radio`, `danger`) take precedence over `FREE_FLIGHT_ACTIVITY`, which maps
 * sporting (`type 28`), uncontrolled, and unclassified `other` free-flight areas to non-limiting `notice`.
 */
export function airspaceKind(type: number, cls: string, activity = 0): AirspaceKind | 'drop' {
  const entry = AIRSPACE_TYPES[type];
  if (!entry) throw new Error(`unknown OpenAIP airspace type ${type}`);
  const rule = entry[2];
  const freeFlight = activity === FREE_FLIGHT_ACTIVITY;
  const uncontrolled = cls !== '' && 'EFG'.includes(cls);
  if (rule === 'classed') return uncontrolled ? (freeFlight ? 'notice' : 'drop') : 'ctl';
  if (rule === 'other') return uncontrolled ? (freeFlight ? 'notice' : 'drop') : cls ? 'ctl' : freeFlight ? 'notice' : 'danger';
  if (type === SPORTING_TYPE && freeFlight) return 'notice';
  return rule;
}

/** A vertical limit as published: metres or feet above `GND`/`MSL`, or a flight level (`FL`, datum `STD`). `UNL` is an unlimited ceiling. */
export type AirspaceLimit =
  | { readonly v: number; readonly u: 'm' | 'ft'; readonly d: 'GND' | 'MSL' }
  | { readonly v: number; readonly u: 'FL'; readonly d: 'STD' }
  | { readonly u: 'UNL' };

const FOOT_M = 0.3048;
/** OpenAIP limit units and datums. */
const UNIT: Readonly<Record<number, 'm' | 'ft' | 'FL'>> = { 0: 'm', 1: 'ft', 6: 'FL' };
const DATUM: Readonly<Record<number, 'GND' | 'MSL' | 'STD'>> = { 0: 'GND', 1: 'MSL', 2: 'STD' };
/** FL999 and above is how OpenAIP writes unlimited. */
const UNLIMITED_FL = 999;

/**
 * Normalises an OpenAIP limit; throws on a unit or datum it doesn't know. A flight level is a pressure level whatever
 * datum it is filed with, and feet or metres on the standard datum are a flight level.
 */
export function airspaceLimit(raw: { value: number; unit: number; referenceDatum: number }): AirspaceLimit {
  const u = UNIT[raw.unit];
  const d = DATUM[raw.referenceDatum];
  if (!u) throw new Error(`unknown limit unit ${raw.unit}`);
  if (!d) throw new Error(`unknown limit datum ${raw.referenceDatum}`);
  if (!Number.isFinite(raw.value) || raw.value < 0) throw new Error(`bad limit value ${raw.value}`);
  const fl = u === 'FL' ? raw.value : d === 'STD' ? (u === 'ft' ? raw.value : raw.value / FOOT_M) / 100 : null;
  if (fl !== null) return fl >= UNLIMITED_FL ? { u: 'UNL' } : { v: Math.round(fl), u: 'FL', d: 'STD' };
  return { v: raw.value, u: u as 'm' | 'ft', d: d as 'GND' | 'MSL' };
}

/** A limit's published number in metres (a flight level at standard pressure), for comparing like datums. */
export function limitMetres(limit: AirspaceLimit): number {
  if (limit.u === 'UNL') return Infinity;
  return limit.u === 'FL' ? limit.v * 100 * FOOT_M : limit.u === 'ft' ? limit.v * FOOT_M : limit.v;
}

/** True for a limit at the surface: zero above ground, or zero above sea level. */
export const isSurface = (limit: AirspaceLimit) => limit.u !== 'UNL' && limit.u !== 'FL' && limit.v === 0;

/**
 * Conservative floor in metres above sea level: never above the limit's true height. An AGL limit counts as if the
 * ground were at sea level; a flight level as its height at 960 hPa and ISA −20 °C, (FL × 30.48 − 460) × 0.92.
 */
export function floorLowM(limit: AirspaceLimit): number {
  if (limit.u === 'FL') return Math.max(0, (limitMetres(limit) - 460) * 0.92);
  return limitMetres(limit);
}

/**
 * Conservative ceiling in metres above sea level: never below the limit's true height. An AGL limit sits on `groundM`,
 * the highest ground it applies over; a flight level at 1040 hPa and ISA +20 °C, (FL × 30.48 + 300) × 1.08.
 */
export function ceilingHighM(limit: AirspaceLimit, groundM: number): number {
  if (limit.u === 'UNL') return Infinity;
  if (limit.u === 'FL') return (limitMetres(limit) + 300) * 1.08;
  return limitMetres(limit) + (limit.d === 'GND' ? groundM : 0);
}

/** A limit as published: `3000ft`, `FL95`, `300m AGL`, `SFC`, `UNL`. */
export function limitText(limit: AirspaceLimit): string {
  if (limit.u === 'UNL') return 'UNL';
  if (limit.u === 'FL') return `FL${limit.v}`;
  if (isSurface(limit)) return 'SFC';
  return `${Math.round(limit.v)}${limit.u}${limit.d === 'GND' ? ' AGL' : ''}`;
}

/** A limit as a chart's box prints it: feet bare, `FL125`, `1500 AGL`, `600m`, `SFC`, `UNL`. */
export const boxText = (limit: AirspaceLimit) => limitText(limit).replace(/^(\d+)ft/, '$1');

/** What a map label shows: the floor, or `SFC–<ceiling>` for airspace from the ground. */
export function floorText(floor: AirspaceLimit, ceiling: AirspaceLimit): string {
  return isSurface(floor) ? `SFC–${limitText(ceiling)}` : limitText(floor);
}

/** A limit as a tile string, `<v> <unit> <datum>` or `UNL`. */
export const limitKey = (limit: AirspaceLimit) => limit.u === 'UNL' ? 'UNL' : `${limit.v} ${limit.u} ${limit.d}`;
/** A tile string back as its limit. */
export function parseLimitKey(key: string): AirspaceLimit {
  if (key === 'UNL') return { u: 'UNL' };
  const [v, u, d] = key.split(' ');
  return { v: Number(v), u, d } as AirspaceLimit;
}

/** The one tag format of the charts: short name, class, and the floor (`floorText`): `CTR ANNECY D SFC–4000ft`. */
export const tagText = (short: string, cls: string, floor: AirspaceLimit, ceiling: AirspaceLimit) => [short, cls, floorText(floor, ceiling)].filter(Boolean).join(' ');

/** Map priority: no-go and caution before controlled, then the lower floor. Lower sorts first. */
export function labelPriority(kind: AirspaceKind, lowM: number): number {
  return (kind === 'nogo' || kind === 'danger' ? 0 : 100_000) + Math.min(99_999, Math.round(lowM));
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The short name tags show: the type code, then the name with its type word removed (`ANNECY CTR` → `CTR ANNECY`).
 * A name that already carries the code as a designator (`LF-R 45 A`, `EBR17B`, `TMZ/RMZ HORTA`) stays verbatim, and
 * so do types without a code.
 */
export function shortName(type: number, name: string): string {
  const [code, word] = AIRSPACE_TYPES[type] ?? ['', ''];
  const clean = name.replace(/\s+/g, ' ').trim();
  if (!code) return clean;
  const wordAt = new RegExp(`(^| )${escape(word)}(?= |$)`);
  if (wordAt.test(clean)) {
    const rest = clean.replace(wordAt, ' ').replace(/\s+/g, ' ').trim();
    return rest ? `${code} ${rest}` : code;
  }
  // The code as its own token, or after a two-letter ICAO prefix (EBR17B, LF-R 45).
  if (new RegExp(`(^|[ /-])([A-Z]{2}-?)?${escape(code)}(?=[ \\d/-]|$)`).test(clean)) return clean;
  return clean ? `${code} ${clean}` : code;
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
