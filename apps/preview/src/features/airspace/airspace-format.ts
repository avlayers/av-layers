// Airspace rules shared by the data build (`scripts/airspace.ts`) and the map, card and charts.
// Source: OpenAIP airspace records (https://www.openaip.net, CC BY-NC 4.0). Codes are the OpenAIP API's enums.

/** How an airspace draws: hard controlled (`ctl`, solid blue; `radio`, dashed blue), hard no-go (`nogo`, solid magenta), caution (`danger`, dashed magenta), `notice` (thin dashed, no tint or label). */
export type AirspaceKind = 'ctl' | 'radio' | 'nogo' | 'danger' | 'notice';

type Rule = AirspaceKind | 'drop' | 'classed';

/** OpenAIP `type` → abbreviation used in short names, and how it draws. `classed`: controlled at ICAO class A–D, dropped otherwise. Every code is listed: an unknown one fails the build. */
export const AIRSPACE_TYPES: Readonly<Record<number, readonly [code: string, word: string, rule: Rule]>> = {
  0: ['', '', 'danger'], // Other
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
  16: ['MTR', 'MTR', 'drop'],
  17: ['A', 'ALERT', 'danger'],
  18: ['W', 'WARNING', 'danger'],
  19: ['', 'PROTECTED', 'nogo'],
  20: ['HTZ', 'HTZ', 'radio'],
  21: ['', 'GLIDING', 'drop'],
  22: ['TRP', 'TRP', 'drop'],
  23: ['TIZ', 'TIZ', 'radio'],
  24: ['TIA', 'TIA', 'radio'],
  25: ['MTA', 'MTA', 'danger'],
  26: ['CTA', 'CTA', 'classed'],
  27: ['ACC', 'ACC', 'drop'],
  28: ['', '', 'danger'], // aerial sporting or recreational activity
  29: ['', '', 'nogo'], // low altitude overflight restriction
  30: ['MRT', 'MRT', 'drop'], // military route
  31: ['TFR', 'TFR', 'nogo'],
  32: ['', '', 'drop'], // VFR sector
  33: ['FIS', 'FIS', 'drop'],
  34: ['LTA', 'LTA', 'classed'],
  35: ['UTA', 'UTA', 'classed'],
  36: ['MCTR', 'MCTR', 'ctl']
};

/** OpenAIP `icaoClass`: 0–6 are A–G, 8 is unclassified. */
const ICAO_CLASS: Readonly<Record<number, string>> = { 0: 'A', 1: 'B', 2: 'C', 3: 'D', 4: 'E', 5: 'F', 6: 'G', 8: '' };

export function icaoClass(code: number): string {
  const letter = ICAO_CLASS[code];
  if (letter === undefined) throw new Error(`unknown OpenAIP icaoClass ${code}`);
  return letter;
}

/** How an OpenAIP type and class draw, or `drop`. Throws on a code the table doesn't list. */
export function airspaceKind(type: number, cls: string): AirspaceKind | 'drop' {
  const entry = AIRSPACE_TYPES[type];
  if (!entry) throw new Error(`unknown OpenAIP airspace type ${type}`);
  const rule = entry[2];
  if (rule === 'classed') return cls && 'ABCD'.includes(cls) ? 'ctl' : 'drop';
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

/** Normalises an OpenAIP limit; throws on a unit or datum it doesn't know or a pair that contradicts itself (a flight level above ground). */
export function airspaceLimit(raw: { value: number; unit: number; referenceDatum: number }): AirspaceLimit {
  const u = UNIT[raw.unit];
  const d = DATUM[raw.referenceDatum];
  if (!u) throw new Error(`unknown limit unit ${raw.unit}`);
  if (!d) throw new Error(`unknown limit datum ${raw.referenceDatum}`);
  if (!Number.isFinite(raw.value) || raw.value < 0) throw new Error(`bad limit value ${raw.value}`);
  if ((u === 'FL') !== (d === 'STD')) throw new Error(`limit ${raw.value} ${u} ${d}: flight levels and the standard datum go together`);
  if (u === 'FL') return raw.value >= UNLIMITED_FL ? { u: 'UNL' } : { v: raw.value, u, d: 'STD' };
  return { v: raw.value, u, d: d as 'GND' | 'MSL' };
}

const metres = (limit: { v: number; u: 'm' | 'ft' }) => limit.u === 'ft' ? limit.v * FOOT_M : limit.v;

/** True for a limit at the surface. */
export const isSurface = (limit: AirspaceLimit) => limit.u !== 'UNL' && limit.u !== 'FL' && limit.d === 'GND' && limit.v === 0;

/**
 * Conservative floor in metres above sea level: never above the limit's true height. An AGL limit counts as if the
 * ground were at sea level; a flight level as its height at 960 hPa and ISA −20 °C, (FL × 30.48 − 460) × 0.92.
 */
export function floorLowM(limit: AirspaceLimit): number {
  if (limit.u === 'UNL') return Infinity;
  if (limit.u === 'FL') return Math.max(0, (limit.v * 100 * FOOT_M - 460) * 0.92);
  return metres(limit);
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

/** Map priority: no-go and caution before controlled, then the lower floor. Lower sorts first. */
export function labelPriority(kind: AirspaceKind, lowM: number): number {
  return (kind === 'nogo' || kind === 'danger' ? 0 : 100_000) + Math.min(99_999, Math.round(lowM));
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The short name chips and tags show: the type code, then the name with its type word removed (`ANNECY CTR` →
 * `CTR ANNECY`). A name that already carries the code as a designator (`LF-R 45 A`, `R185`) stays verbatim, and so
 * do types without a code.
 */
export function shortName(type: number, name: string): string {
  const [code, word] = AIRSPACE_TYPES[type] ?? ['', '', 'drop'];
  const clean = name.replace(/\s+/g, ' ').trim();
  if (!code) return clean;
  const wordAt = new RegExp(`(^|\\s)${escape(word)}(?=\\s|$)`);
  if (wordAt.test(clean)) {
    const rest = clean.replace(wordAt, ' ').replace(/\s+/g, ' ').trim();
    return rest ? `${code} ${rest}` : code;
  }
  if (new RegExp(`(^|[\\s-])${escape(code)}(?=[\\s\\d-]|$)`).test(clean)) return clean;
  return clean ? `${code} ${clean}` : code;
}
