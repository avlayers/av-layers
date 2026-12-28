// Source: openAIP airspace records (https://www.openaip.net, CC BY-NC 4.0). Codes are the OpenAIP API's enums.
import { METRES_PER_FOOT } from '@av/contracts/units';
import type { AirspaceKind, AirspaceLimit } from '@av/contracts/airspace';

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
  const fl = u === 'FL' ? raw.value : d === 'STD' ? (u === 'ft' ? raw.value : raw.value / METRES_PER_FOOT) / 100 : null;
  if (fl !== null) return fl >= UNLIMITED_FL ? { u: 'UNL' } : { v: Math.round(fl), u: 'FL', d: 'STD' };
  return { v: raw.value, u: u as 'm' | 'ft', d: d as 'GND' | 'MSL' };
}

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
