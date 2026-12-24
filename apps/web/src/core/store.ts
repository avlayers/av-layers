/** What the phone remembers. Places, the open route, the last view and the units live under the old app's names, so both apps show the same ones. */
import {
  bareSpot,
  decodeLine,
  encodePoints,
  IMPERIAL,
  latLon,
  METRIC,
  PILOTS,
  WINGS,
  xy,
  type LatLon,
  type Spot,
  type Units
} from '@av/pilot';
import { zoomOf } from '@av/map';
import { S, type SavedRoute, type State } from './state.ts';
import { isLayer, scaleOfZoom } from './link.ts';

export interface Shelf {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
/** Shared with the old app. */
const PLACES = 'av.places.v1';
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
const FIX_LASTS_MS = 86_400_000;

const read = (shelf: Shelf | null, key: string): string | null => {
  try {
    return shelf?.getItem(key) ?? null;
  } catch {
    return null;
  }
};
const parsed = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? 'null');
  } catch {
    return null;
  }
};
const write = (shelf: Shelf | null, key: string, value: string | null): void => {
  try {
    if (value === null) shelf?.removeItem(key);
    else if (shelf?.getItem(key) !== value) shelf?.setItem(key, value);
  } catch {
    /* full or blocked: the next visit starts without it */
  }
};
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
export function phone(): Shelf | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

/**
 * Settings that are kept, and what each may be. What an older or a newer version of the app left behind, or something broken, counts as
 * not there, so no entry can keep the app from starting.
 */
type Fits = (value: unknown) => boolean;
const flag: Fits = value => typeof value === 'boolean';
const oneOf =
  (...known: readonly string[]): Fits =>
  value =>
    typeof value === 'string' && known.includes(value);
const number =
  (least: number, most: number): Fits =>
  value =>
    typeof value === 'number' && value >= least && value <= most;
const all =
  (parts: Readonly<Record<string, Fits>>): Fits =>
  value =>
    Object.entries(parts).every(([key, fits]) => fits(record(value)[key]));
const numbers = (like: object): Fits => all(Object.fromEntries(Object.keys(like).map(key => [key, number(0, 10_000)])));
const isUnits = all({
  height: oneOf('m', 'ft'),
  distance: oneOf('km', 'mi'),
  wind: oneOf('km/h', 'mph', 'kt', 'm/s'),
  climb: oneOf('m/s', 'ft/min', 'kt'),
  temp: oneOf('°C', '°F')
});
const KEPT = {
  pilot: oneOf(...Object.keys(PILOTS)),
  limits: numbers(PILOTS.local),
  wing: numbers(WINGS.std),
  wingId: oneOf(...Object.keys(WINGS)),
  theme: oneOf('stone', 'slate', 'chart', 'classic', 'sat'),
  model: value => value === null || typeof value === 'string',
  words: flag,
  keysOff: flag,
  above: flag
} satisfies Partial<Record<keyof State, Fits>>;
const KEPT_MAP = {
  layer: value => typeof value === 'string' && isLayer(value),
  fade: number(0, 1),
  mark: oneOf('barb', 'arrow'),
  height: value => {
    const { kind, metres } = record(value);
    return kind === 'launch' || kind === 'top' || ((kind === 'sea' || kind === 'ground') && number(1, 9000)(metres));
  },
  wind: flag,
  flow: flag,
  marks: flag,
  numbers: flag,
  peaks: flag,
  launches: flag,
  live: flag,
  airspace: flag,
  rain: flag,
  cloud: flag,
  meeting: flag,
  pressure: flag
} satisfies Partial<Record<keyof State['map'], Fits>>;
/** The entries of `from` that fit. */
const fitting = (from: Record<string, unknown>, table: Readonly<Record<string, Fits>>): object =>
  Object.fromEntries(Object.entries(table).flatMap(([key, fits]) => (fits(from[key]) ? [[key, from[key]]] : [])));
/** What of `from` the table keeps. */
const kept = (from: object, table: object): object =>
  Object.fromEntries(Object.keys(table).map(key => [key, from[key as keyof typeof from]]));

interface Place {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly own?: true;
  readonly wind?: number;
}
const placesIn = (text: string | null): readonly Place[] => {
  const list = parsed(text);
  return Array.isArray(list)
    ? list.flatMap((item): Place[] => {
        const { name, lat, lon, own, wind } = record(item);
        return typeof name === 'string' &&
          typeof lat === 'number' &&
          typeof lon === 'number' &&
          Math.abs(lat) <= 85 &&
          Math.abs(lon) <= 180
          ? [{ name, lat, lon, ...(own === true ? { own } : {}), ...(typeof wind === 'number' ? { wind } : {}) }]
          : [];
      })
    : [];
};
/** As the phone had them, so what only the old app keeps with a place survives. */
const before = new Map<string, Place>();
/** A saved place before its launch or its ground has loaded: the name and the position are enough to list it. */
const standIn = ({ name, lat, lon, own }: Place): Spot =>
  bareSpot({ id: `${lat.toFixed(5)},${lon.toFixed(5)}`, name, area: '', lat, lon, kind: own ? 'pin' : 'launch' });
/** A place its pilot never named. The old app throws a place without a name away. */
export const UNNAMED = 'My place';
const placeOf = ({ name, lat, lon, kind }: Spot): Place => ({
  name: name.trim().slice(0, 60) || UNNAMED,
  lat: Math.round(lat * 1e5) / 1e5,
  lon: Math.round(lon * 1e5) / 1e5,
  ...(kind === 'pin' ? { own: true } : {})
});

export function unitsIn(shelf: Shelf | null, language: string, own?: unknown): Units {
  if (isUnits(own)) return own as Units;
  const system = read(shelf, UNITS) ?? (/-US\b/.test(language) ? 'imperial' : 'metric');
  const climb = read(shelf, CLIMB);
  const wind = read(shelf, WIND);
  return {
    ...(system === 'imperial' ? IMPERIAL : METRIC),
    ...(climb === 'ft/min' || climb === 'm/s' ? { climb } : {}),
    ...(wind === 'mph' || wind === 'km/h' ? { wind } : {})
  };
}
/** Brings back what the phone knows. Broken entries are left out, one by one. */
export function restore(shelf: Shelf | null, language: string, now: number): void {
  const own = record(parsed(read(shelf, OWN)));
  const map = record(own['map']);
  Object.assign(S, fitting(own, KEPT));
  Object.assign(S.map, fitting(map, KEPT_MAP));
  S.units = unitsIn(shelf, language, own['units']);
  S.saved = placesIn(read(shelf, PLACES)).map(place => {
    const spot = standIn(place);
    before.set(spot.id, place);
    return spot;
  });
  const view = record(parsed(read(shelf, VIEW)));
  const lat = Number(view['lat']);
  const lon = Number(view['lon']);
  const zoom = Number(view['z']);
  if (view['lat'] !== undefined && Math.abs(lat) <= 85 && Math.abs(lon) <= 180 && Number.isFinite(zoom)) {
    [S.map.x, S.map.y] = xy(lat, lon);
    S.map.k = scaleOfZoom(zoom);
  }
  const fix = record(parsed(read(shelf, FIX)));
  if (typeof fix['lat'] === 'number' && typeof fix['lon'] === 'number' && now - Number(fix['atMs']) < FIX_LASTS_MS)
    S.me = xy(fix['lat'], fix['lon']);
  const line = decodeLine(read(shelf, ROUTE) ?? '');
  if (line) S.route.points = line;
  const routes = parsed(read(shelf, ROUTES));
  if (Array.isArray(routes))
    S.routes = routes.flatMap((item): SavedRoute[] => {
      const { id, name, route } = record(item);
      const points = typeof route === 'string' ? decodeLine(route) : null;
      return points && typeof id === 'string' && typeof name === 'string' ? [{ id, name, points }] : [];
    });
}
/** Writes what changed. Cheap enough to call after every command. */
export function keep(shelf: Shelf | null): void {
  write(shelf, OWN, JSON.stringify({ ...kept(S, KEPT), units: S.units, ...S.sent?.own, map: kept(S.map, KEPT_MAP) }));
  write(shelf, UNITS, S.units.height === 'ft' ? 'imperial' : 'metric');
  write(shelf, CLIMB, S.units.climb === 'kt' ? null : S.units.climb);
  write(shelf, WIND, S.units.wind === 'km/h' || S.units.wind === 'mph' ? S.units.wind : null);
  if (S.saved.length || read(shelf, PLACES) !== null)
    write(shelf, PLACES, JSON.stringify(S.saved.map(spot => ({ ...before.get(spot.id), ...placeOf(spot) }))));
  if (S.routes.length || read(shelf, ROUTES) !== null)
    write(
      shelf,
      ROUTES,
      JSON.stringify(S.routes.map(({ id, name, points }) => ({ id, name, route: encodePoints(points) })))
    );
  write(shelf, ROUTE, S.route.points.length > 1 ? encodePoints(S.route.points) : null);
  const { lat, lon }: LatLon = latLon([S.map.x, S.map.y]);
  write(shelf, VIEW, JSON.stringify({ lat: lat.toFixed(4), lon: lon.toFixed(4), z: zoomOf(S.map.k).toFixed(2) }));
}
/** Has nobody looked at a map on this phone yet, in either app? */
export const isNew = (shelf: Shelf | null): boolean => read(shelf, VIEW) === null;
/** Counts the visits: on the first ones the signs say their names. */
export function visit(shelf: Shelf | null): number {
  const before = Number(read(shelf, VISITS)) || 0;
  write(shelf, VISITS, String(before + 1));
  return before;
}
/** Everything the app ever wrote on this phone. */
export function wipe(shelf: Shelf | null): void {
  for (const key of [PLACES, ROUTE, VIEW, FIX, UNITS, CLIMB, WIND, OWN, ROUTES, VISITS]) write(shelf, key, null);
}
