/**
 * Settings and saved data in the local storage. Places, the open route, the last view and the units have the keys and the formats of v1, so
 * both versions share them. An entry is written only if it changed in this window, so windows do not overwrite each other.
 */
import { validPosition, xy } from '@av/pilot';
import { DAY_MS, MINUTE_MS } from '@av/air/math';
import { FIX_KEY, PACKS_KEY, VIEW_KEY, WIPE_KEY } from '@av/versions';
import { scaleOfZoom, viewParts } from '../link/index.ts';
import { S } from '../state.ts';
import { borrow, clearBorrowed } from './borrowed.ts';
import { PLACES } from './places.ts';
import { ROUTES, routesNow } from './routes.ts';
import { SETTINGS, settingsNow } from './settings.ts';
import { fieldsIn, localStore, read, tryRead, write, type Entry, type Store } from './storage.ts';
import { defaultUnits, UNIT_ENTRIES, useDefaultUnits } from './units.ts';

export { choose, ownValue } from './borrowed.ts';
export { PLACES } from './places.ts';
export { localStore, read, write, type Store } from './storage.ts';

/** Whether the device stores offline areas: v1 and v2 set `PACKS_KEY` with the first one. */
export const keepsPacks = (): boolean => read(localStore(), PACKS_KEY) === '1';

const VIEW: Entry = {
  key: VIEW_KEY,
  write: () => JSON.stringify(viewParts(S.map)),
  read(text) {
    const { lat, lon, z } = fieldsIn(text);
    const at = validPosition(Number(lat), Number(lon));
    const zoom = Number(z);
    if (!at || !Number.isFinite(zoom)) return;
    [S.map.x, S.map.y] = xy(at.lat, at.lon);
    S.map.k = scaleOfZoom(zoom);
  }
};
const ENTRIES: readonly Entry[] = [...SETTINGS, ...UNIT_ENTRIES, PLACES, ...ROUTES, VIEW];

/** An entry at the last synchronization: its text in the storage, and the text for the state of this window. */
interface Synced {
  readonly stored: string | null;
  readonly own: string | null;
}
const synced = new Map<string, Synced>();
const isChanged = (entry: Entry): boolean => entry.write() !== synced.get(entry.key)?.own;
/** The user data that could not be stored, by key. */
const lost = new Map<string, string | null>();

/** The last position of the device, written by v1, and its greatest age, ms. */
const POSITION_MS = DAY_MS;
/** A position from later than this is from a wrong clock, ms. */
const CLOCK_MS = MINUTE_MS;
function restorePosition(store: Store | null, now: number): void {
  const { lat, lon, atMs } = fieldsIn(read(store, FIX_KEY));
  if (typeof lat !== 'number' || typeof lon !== 'number' || typeof atMs !== 'number') return;
  const at = validPosition(lat, lon);
  const age = now - atMs;
  if (at && age > -CLOCK_MS && age < POSITION_MS) S.me = { at: xy(at.lat, at.lon), ms: atMs };
}

interface Device {
  readonly language: string;
  readonly zone: string;
  readonly now: number;
}
let wipe: string | null = null;
let isStopped = false;
/** Starts a new page's storage session. Values that are not valid are left out. */
export function restore(store: Store | null, { language, zone, now }: Device): void {
  isStopped = false;
  clearBorrowed();
  wipe = read(store, WIPE_KEY);
  useDefaultUnits(defaultUnits(language, zone));
  const texts = ENTRIES.map(({ key }) => read(store, key));
  const formerText = ({ formerKey }: Entry): string | null => (formerKey === undefined ? null : read(store, formerKey));
  ENTRIES.forEach((entry, i) => entry.read(texts[i] ?? formerText(entry), store));
  ENTRIES.forEach((entry, i) => synced.set(entry.key, { stored: texts[i]!, own: entry.write() }));
  lost.clear();
  restorePosition(store, now);
}
/** Applies the settings and the route of a link without storing them. */
export const borrowSettings = (change: () => void): void =>
  borrow(() => ({ ...settingsNow(), ...routesNow() }), change);

/** A failed read cannot be treated as a deletion. Leave the edit pending for a later retry. */
function textToStore(store: Store | null, entry: Entry, last: Synced | undefined, own: string | null) {
  if (!entry.merge || !last || !store) return own;
  const latest = tryRead(store, entry.key);
  if (latest === undefined) return undefined;
  return latest === last.stored ? own : entry.merge(last.own, own, latest);
}
/** Writes the changes of this window, also those that could not be stored before. Returns false once for each user data that is not stored. */
export function save(store: Store | null, onMerge?: () => void): boolean {
  const marker = tryRead(store, WIPE_KEY);
  if (isStopped || (marker !== undefined && marker !== wipe)) return true;
  let isSafe = true;
  let merged = false;
  for (const entry of ENTRIES) {
    const { key, isUserData } = entry;
    const own = entry.write();
    const last = synced.get(key);
    if (own === last?.own) continue;
    const text = marker === undefined ? undefined : textToStore(store, entry, last, own);
    const stored = text && entry.forStorage ? entry.forStorage(text, store) : text;
    if (stored !== undefined && write(store, key, stored)) {
      if (entry.obsoleteKey) write(store, entry.obsoleteKey, null);
      if (text !== undefined && text !== own) {
        entry.read(text);
        merged = true;
      }
      synced.set(key, { stored, own: text === own ? own : entry.write() });
      lost.delete(key);
    } else if (isUserData && lost.get(key) !== own) {
      lost.set(key, own);
      isSafe = false;
    }
  }
  if (merged) onMerge?.();
  return isSafe;
}
/** Reads the changes of other windows, except for entries that also changed in this window. Returns whether there were any. */
export function syncWindows(store: Store | null): boolean {
  if (!store) return false;
  const current = (entry: Entry) => {
    const stored = tryRead(store, entry.key);
    return stored === undefined ? [] : [{ entry, stored }];
  };
  const differs = ({ entry, stored }: ReturnType<typeof current>[number]) => stored !== synced.get(entry.key)?.stored;
  const changed = ENTRIES.filter(entry => entry.isShared && !UNIT_ENTRIES.includes(entry) && !isChanged(entry))
    .flatMap(current)
    .filter(differs);
  /* The unit overrides and the v2 mirror describe one selection. Compare them with the same snapshot. */
  if (!UNIT_ENTRIES.some(isChanged)) {
    const units = UNIT_ENTRIES.flatMap(current);
    if (units.length === UNIT_ENTRIES.length && units.some(differs)) changed.push(...units);
  }
  for (const { entry, stored } of changed) entry.read(stored);
  for (const { entry, stored } of changed) synced.set(entry.key, { stored, own: entry.write() });
  return changed.length > 0;
}

/** Whether neither version has been used on this device. */
export const isFirstVisit = (store: Store | null): boolean => read(store, VIEW.key) === null;
const VISITS = 'wm.visits.v1';
/** Counts this visit and returns the number of earlier ones. */
export function countVisit(store: Store | null): number {
  const before = Number(read(store, VISITS)) || 0;
  write(store, VISITS, String(before + 1));
  return before;
}
/** Stops all writing until the page is loaded again. */
export const stopSaving = (): void => {
  isStopped = true;
};
