/**
 * What the phone remembers. Places, the open route, the last view and the units have the old app's names, so both apps show the same ones.
 * An entry is written when it changed in this window, and never over what another window has written meanwhile.
 */
import { zoomOf } from '@av/map';
import { latLon, xy } from '@av/pilot';
import { scaleOfZoom } from '../link/index.ts';
import { S } from '../state.ts';
import { PLACES } from './places.ts';
import { lendRoute, ROUTES } from './routes.ts';
import { borrowSettings as lendSettings, SETTINGS } from './settings.ts';
import { fieldsIn, read, write, type Entry, type Shelf } from './shelf.ts';
import { startAtHome, UNIT_ENTRIES, unitsAtHome } from './units.ts';

export { UNNAMED } from './places.ts';
export { phone, type Shelf } from './shelf.ts';

const VIEW: Entry = {
  key: 'av.view.v1',
  write() {
    const { lat, lon } = latLon([S.map.x, S.map.y]);
    return JSON.stringify({ lat: lat.toFixed(4), lon: lon.toFixed(4), z: zoomOf(S.map.k).toFixed(2) });
  },
  read(text) {
    const { lat, lon, z } = fieldsIn(text);
    const [north, east, zoom] = [Number(lat), Number(lon), Number(z)];
    if (lat === undefined || !(Math.abs(north) <= 85) || !(Math.abs(east) <= 180) || !Number.isFinite(zoom)) return;
    [S.map.x, S.map.y] = xy(north, east);
    S.map.k = scaleOfZoom(zoom);
  }
};
const ENTRIES: readonly Entry[] = [...SETTINGS, ...UNIT_ENTRIES, PLACES, ...ROUTES, VIEW];

/** What was on the phone when this window last looked, and what it would have written then. */
interface Agreed {
  readonly there: string | null;
  readonly here: string | null;
}
const agreed = new Map<string, Agreed>();
const isChanged = (entry: Entry): boolean => entry.write() !== agreed.get(entry.key)?.here;

/** Where the pilot stood, as the old app kept it. It counts for a day, ms. */
const FIX = 'av.fix.v1';
const FIX_LASTS_MS = 86_400_000;
function restoreFix(shelf: Shelf | null, now: number): void {
  const { lat, lon, atMs } = fieldsIn(read(shelf, FIX));
  if (typeof lat !== 'number' || typeof lon !== 'number' || typeof atMs !== 'number') return;
  if (now - atMs < FIX_LASTS_MS) S.me = { at: xy(lat, lon), ms: atMs };
}

interface Home {
  readonly language: string;
  readonly zone: string;
  readonly now: number;
}
/** Brings back what the phone knows. Whatever is broken is left out, value by value. */
export function restore(shelf: Shelf | null, { language, zone, now }: Home): void {
  startAtHome(unitsAtHome(language, zone));
  const texts = ENTRIES.map(({ key }) => read(shelf, key));
  const formerText = ({ formerKey }: Entry): string | null => (formerKey === undefined ? null : read(shelf, formerKey));
  ENTRIES.forEach((entry, i) => entry.read(texts[i] ?? formerText(entry)));
  ENTRIES.forEach((entry, i) => agreed.set(entry.key, { there: texts[i]!, here: entry.write() }));
  restoreFix(shelf, now);
}
/** Shows what a link says for this visit. What the pilot had there stays his. */
export const borrowSettings = (change: () => void): void => lendSettings(() => lendRoute(change));

let isStopped = false;
/** Writes what changed in this window. False when the phone did not keep something the pilot saved. */
export function keep(shelf: Shelf | null): boolean {
  if (isStopped) return true;
  const changed = ENTRIES.filter(isChanged);
  const isKept = changed.map(entry => {
    const here = entry.write();
    const isWritten = write(shelf, entry.key, here);
    agreed.set(entry.key, { there: isWritten ? here : read(shelf, entry.key), here });
    return isWritten || !entry.isPrecious;
  });
  return isKept.every(Boolean);
}
/** Takes over what another window, or the old app, has changed. True when there was something. What changed here as well stays as it is here. */
export function catchUp(shelf: Shelf | null): boolean {
  const fresh = ENTRIES.filter(entry => entry.isShared && !isChanged(entry)).flatMap(entry => {
    const there = read(shelf, entry.key);
    return there === agreed.get(entry.key)?.there ? [] : [{ entry, there }];
  });
  for (const { entry, there } of fresh) entry.read(there);
  for (const { entry, there } of fresh) agreed.set(entry.key, { there, here: entry.write() });
  return fresh.length > 0;
}

/** Has nobody looked at a map on this phone yet, in either app? */
export const isNew = (shelf: Shelf | null): boolean => read(shelf, VIEW.key) === null;
const VISITS = 'wm.visits.v1';
/** Counts the visits and answers how many there were before: on the first ones the signs say their names. */
export function visit(shelf: Shelf | null): number {
  const before = Number(read(shelf, VISITS)) || 0;
  write(shelf, VISITS, String(before + 1));
  return before;
}
/** Nothing is written any more until the page starts anew. */
export const stopKeeping = (): void => {
  isStopped = true;
};
