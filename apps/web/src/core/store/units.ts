/**
 * The units. v1 stores a system, and separate units of climb and wind. v2 also stores all of its units in an entry of its own. Nothing is
 * stored until the pilot selects a unit; until then both versions use the language of the device.
 */
import { IMPERIAL, METRIC, UNITS, type Units } from '@av/pilot';
import { S } from '../state.ts';
import { each, oneOf } from './readers.ts';
import { fieldsIn, type Entry } from './storage.ts';

/** American English is the default in many countries, so imperial units also need a time zone of the United States. */
const US_ZONE =
  /^(America\/(New_York|Detroit|Chicago|Denver|Phoenix|Boise|Los_Angeles|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak|Indiana|Kentucky|Louisville|Menominee|North_Dakota)|Pacific\/Honolulu|US\/)/;
export const defaultUnits = (language: string, zone: string): Units =>
  /-US\b/.test(language) && US_ZONE.test(zone) ? IMPERIAL : METRIC;

const reader = each<Units>({
  height: oneOf(UNITS.height),
  distance: oneOf(UNITS.distance),
  wind: oneOf(UNITS.wind),
  climb: oneOf(UNITS.climb),
  temp: oneOf(UNITS.temp)
});

/** The entries of v1. Null is a unit that is not selected or that v1 does not have. */
const V1 = { system: 'av.units', climb: 'av.climbUnit', wind: 'av.windUnit' } as const;
type V1Name = keyof typeof V1;
type V1Texts = Record<V1Name, string | null>;
/** v1 removes overrides for the defaults of the selected system. Wind in m/s is specific to v2. */
function v1Texts({ height, climb, wind }: Units): V1Texts {
  const base = height === 'ft' ? IMPERIAL : METRIC;
  return {
    system: height === 'ft' ? 'imperial' : 'metric',
    climb: climb === base.climb ? null : climb,
    wind: wind === base.wind || wind === 'm/s' ? null : wind
  };
}
const stored: V1Texts = { system: null, climb: null, wind: null };
/** Early versions of v1 wrote this entry at every start, so only `imperial` was a choice of the pilot. */
const EARLY = 'preview-units';
let early: string | null = null;
let defaults: Units = METRIC;
function v1Units(): Units {
  const system = { imperial: IMPERIAL, metric: METRIC }[stored.system ?? early ?? ''] ?? defaults;
  const { climb, wind } = reader(stored, system);
  return { ...system, climb, wind };
}
const earlyEntry: Entry = {
  key: EARLY,
  /* never written, because it never changes */
  write: () => null,
  read(text) {
    early = text === 'imperial' ? text : null;
  }
};
const v1Entry = (name: V1Name): Entry => ({
  key: V1[name],
  isShared: true,
  write: () => v1Texts(S.units)[name],
  read(text) {
    stored[name] = text;
    S.units = v1Units();
  }
});
/** The units of v2. They are ignored if another unit was selected in v1 since. */
const v2Entry: Entry = {
  key: 'wm.units.v1',
  isShared: true,
  write: () => JSON.stringify(S.units),
  read(text) {
    if (text === null) return;
    const units = reader(fieldsIn(text), S.units);
    const sameWind = units.wind === S.units.wind || (units.wind === 'm/s' && stored.wind === null);
    if (units.height === S.units.height && units.climb === S.units.climb && sameWind) S.units = units;
  }
};
/** The entry of v2 is last, because it is compared with those of v1. */
export const UNIT_ENTRIES: readonly Entry[] = [
  earlyEntry,
  v1Entry('system'),
  v1Entry('climb'),
  v1Entry('wind'),
  v2Entry
];
export function useDefaultUnits(units: Units): void {
  defaults = units;
  S.units = units;
}
