/**
 * The units. The old app knows two systems, with a climb and a wind of their own; the new one keeps what goes beyond that beside it. While
 * nobody picks a unit nothing is written, and both apps go by the language of the phone.
 */
import { IMPERIAL, METRIC, type Units } from '@av/pilot';
import { S } from '../state.ts';
import { each, oneOf } from './fits.ts';
import { fieldsIn, type Entry } from './shelf.ts';

/** Where a phone that speaks American English is at home; anywhere else it only speaks it. */
const US_ZONE =
  /^(America\/(New_York|Detroit|Chicago|Denver|Phoenix|Boise|Los_Angeles|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak|Indiana|Kentucky|Louisville|Menominee|North_Dakota)|Pacific\/Honolulu|US\/)/;
export const unitsAtHome = (language: string, zone: string): Units =>
  /-US\b/.test(language) && US_ZONE.test(zone) ? IMPERIAL : METRIC;

const reader = each<Units>({
  height: oneOf(['m', 'ft']),
  distance: oneOf(['km', 'mi']),
  wind: oneOf(['km/h', 'mph', 'kt', 'm/s']),
  climb: oneOf(['m/s', 'ft/min', 'kt']),
  temp: oneOf(['°C', '°F'])
});

/** What the old app keeps, under its own names. null: nobody picked it, or the old app has no word for it. */
const OLD = { system: 'av.units', climb: 'av.climbUnit', wind: 'av.windUnit' } as const;
type OldName = keyof typeof OLD;
type OldTexts = Record<OldName, string | null>;
const oldTexts = ({ height, climb, wind }: Units): OldTexts => ({
  system: height === 'ft' ? 'imperial' : 'metric',
  climb: climb === 'kt' ? null : climb,
  wind: wind === 'km/h' || wind === 'mph' ? wind : null
});
const read: OldTexts = { system: null, climb: null, wind: null };
let home: Units = METRIC;
function unitsOfOld(): Units {
  const system = { imperial: IMPERIAL, metric: METRIC }[read.system ?? ''] ?? home;
  const { climb, wind } = reader(read, system);
  return { ...system, climb, wind };
}
const oldEntry = (name: OldName): Entry => ({
  key: OLD[name],
  isShared: true,
  write: () => oldTexts(S.units)[name],
  read(text) {
    read[name] = text;
    S.units = unitsOfOld();
  }
});
/** Holds until somebody picks something else in the old app. */
const ownEntry: Entry = {
  key: 'wm.units.v1',
  isShared: true,
  write: () => JSON.stringify(S.units),
  read(text) {
    if (text === null) return;
    const units = reader(fieldsIn(text), S.units);
    const texts = oldTexts(units);
    const names = Object.keys(OLD) as OldName[];
    if (names.every(name => read[name] === null || read[name] === texts[name])) S.units = units;
  }
};
/** The own one last: it is held against the others. */
export const UNIT_ENTRIES: readonly Entry[] = [oldEntry('system'), oldEntry('climb'), oldEntry('wind'), ownEntry];
/** The units of a phone on which nobody picked any. */
export function startAtHome(units: Units): void {
  home = units;
  S.units = units;
}
