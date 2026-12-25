/** What the phone remembers. Places, the open route, the last view and the units live under the old app's names, so both apps show the same ones. */
import { zoomOf } from '@av/map';
import { decodeLine, encodePoints, IMPERIAL, latLon, METRIC, xy, type Units } from '@av/pilot';
import { scaleOfZoom } from '../link/index.ts';
import { S, type SavedRoute } from '../state.ts';
import { forgetPlaces, readPlaces, writePlaces } from './places.ts';
import { fitting, isUnits, MAP_SETTINGS, SETTINGS } from './settings.ts';
import { fieldsOf, read, readFields, readList, write, type Shelf } from './shelf.ts';

export { UNNAMED } from './places.ts';
export { phone, type Shelf } from './shelf.ts';

/** Shared with the old app. */
const ROUTE = 'av.route.v1';
const VIEW = 'av.view.v1';
const FIX = 'av.fix.v1';
const UNITS = 'av.units';
const CLIMB = 'av.climbUnit';
const WIND = 'av.windUnit';
/** Only the new one has these. */
const OWN = 'wm.settings.v1';
const ROUTES = 'wm.routes.v1';
const VISITS = 'wm.visits.v1';
/** Where the pilot stood counts for a day, ms. */
const FIX_LASTS_MS = 86_400_000;

/** `own` is what this app kept itself: it knows more units than the old one. */
export function unitsIn(shelf: Shelf | null, language: string, own?: unknown): Units {
  if (isUnits(own)) return own;
  const system = read(shelf, UNITS) ?? (/-US\b/.test(language) ? 'imperial' : 'metric');
  const climb = read(shelf, CLIMB);
  const wind = read(shelf, WIND);
  return {
    ...(system === 'imperial' ? IMPERIAL : METRIC),
    ...(climb === 'ft/min' || climb === 'm/s' ? { climb } : {}),
    ...(wind === 'mph' || wind === 'km/h' ? { wind } : {})
  };
}
function writeUnits(shelf: Shelf | null, { height, climb, wind }: Units): void {
  write(shelf, UNITS, height === 'ft' ? 'imperial' : 'metric');
  write(shelf, CLIMB, climb === 'kt' ? null : climb);
  write(shelf, WIND, wind === 'km/h' || wind === 'mph' ? wind : null);
}

function restoreView(shelf: Shelf | null): void {
  const { lat, lon, z } = readFields(shelf, VIEW);
  const [north, east, zoom] = [Number(lat), Number(lon), Number(z)];
  if (lat === undefined || !(Math.abs(north) <= 85) || !(Math.abs(east) <= 180) || !Number.isFinite(zoom)) return;
  [S.map.x, S.map.y] = xy(north, east);
  S.map.k = scaleOfZoom(zoom);
}
function writeView(shelf: Shelf | null): void {
  const { lat, lon } = latLon([S.map.x, S.map.y]);
  write(shelf, VIEW, JSON.stringify({ lat: lat.toFixed(4), lon: lon.toFixed(4), z: zoomOf(S.map.k).toFixed(2) }));
}
function restoreFix(shelf: Shelf | null, now: number): void {
  const { lat, lon, atMs } = readFields(shelf, FIX);
  if (typeof lat === 'number' && typeof lon === 'number' && now - Number(atMs) < FIX_LASTS_MS) S.me = xy(lat, lon);
}
const readRoutes = (shelf: Shelf | null): readonly SavedRoute[] =>
  readList(shelf, ROUTES).flatMap(({ id, name, route }) => {
    const points = typeof route === 'string' ? decodeLine(route) : null;
    return points && typeof id === 'string' && typeof name === 'string' ? [{ id, name, points }] : [];
  });
function writeRoutes(shelf: Shelf | null, routes: readonly SavedRoute[]): void {
  if (!routes.length && read(shelf, ROUTES) === null) return;
  const rows = routes.map(({ id, name, points }) => ({ id, name, route: encodePoints(points) }));
  write(shelf, ROUTES, JSON.stringify(rows));
}

/** Brings back what the phone knows. Broken entries are left out, one by one. */
export function restore(shelf: Shelf | null, language: string, now: number): void {
  const { map, units, ...own } = readFields(shelf, OWN);
  Object.assign(S, fitting(own, SETTINGS));
  Object.assign(S.map, fitting(fieldsOf(map), MAP_SETTINGS));
  S.units = unitsIn(shelf, language, units);
  S.saved = readPlaces(shelf);
  S.routes = readRoutes(shelf);
  S.route.points = decodeLine(read(shelf, ROUTE) ?? '') ?? S.route.points;
  restoreView(shelf);
  restoreFix(shelf, now);
}
/** Writes what changed. Cheap enough to call after every command. */
export function keep(shelf: Shelf | null): void {
  const { route, routes, saved, sent, units } = S;
  /* the limits of a sent link are not the reader's own */
  const own = { ...fitting(S, SETTINGS), units, ...sent?.own, map: fitting(S.map, MAP_SETTINGS) };
  write(shelf, OWN, JSON.stringify(own));
  writeUnits(shelf, units);
  writePlaces(shelf, saved);
  writeRoutes(shelf, routes);
  write(shelf, ROUTE, route.points.length > 1 ? encodePoints(route.points) : null);
  writeView(shelf);
}
/** Has nobody looked at a map on this phone yet, in either app? */
export const isNew = (shelf: Shelf | null): boolean => read(shelf, VIEW) === null;
/** Counts the visits and answers how many there were before: on the first ones the signs say their names. */
export function visit(shelf: Shelf | null): number {
  const before = Number(read(shelf, VISITS)) || 0;
  write(shelf, VISITS, String(before + 1));
  return before;
}
/** Everything the app ever wrote on this phone. */
export function wipe(shelf: Shelf | null): void {
  forgetPlaces(shelf);
  for (const key of [ROUTE, VIEW, FIX, UNITS, CLIMB, WIND, OWN, ROUTES, VISITS]) write(shelf, key, null);
}
