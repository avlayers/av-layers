/** Saved places, in the format of v1. */
import { bareSpot, type Spot } from '@av/pilot';
import { S } from '../state.ts';
import { fieldsOf, listIn, type Entry } from './storage.ts';

/** Longest name, characters. */
const LONGEST = 60;
/** The name of a place without one. v1 deletes places without a name. */
export const UNNAMED = 'My place';
interface Place {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  /** Any place on the map, not a listed launch. */
  readonly own?: true;
}
const isPlace = (value: unknown): value is Place => {
  const { name, lat, lon } = fieldsOf(value);
  const isNumber = typeof lat === 'number' && typeof lon === 'number';
  return typeof name === 'string' && isNumber && Math.abs(lat) <= 85 && Math.abs(lon) <= 180;
};
const idOf = ({ lat, lon }: Pick<Place, 'lat' | 'lon'>): string => `${lat.toFixed(5)},${lon.toFixed(5)}`;
/** A saved place whose launch or ground has not loaded yet. */
const placeholder = (place: Place): Spot =>
  bareSpot({
    id: idOf(place),
    name: place.name,
    area: '',
    lat: place.lat,
    lon: place.lon,
    kind: place.own === true ? 'pin' : 'launch'
  });
const rounded = (degrees: number): number => Math.round(degrees * 1e5) / 1e5;
const placeOf = ({ name, lat, lon, kind }: Spot): Place => ({
  name: name.trim().slice(0, LONGEST) || UNNAMED,
  lat: rounded(lat),
  lon: rounded(lon),
  ...(kind === 'pin' ? { own: true } : {})
});

/** Stored places with all their fields, and rows in an unknown format. Both are written back unchanged. */
let stored = new Map<string, Place>();
let unreadable: readonly unknown[] = [];
export const PLACES: Entry = {
  key: 'av.places.v1',
  formerKey: 'preview-favorite-sites',
  isShared: true,
  isUserData: true,
  write() {
    const rows = S.saved.map(spot => ({ ...stored.get(idOf(spot)), ...placeOf(spot) }));
    return rows.length || stored.size || unreadable.length ? JSON.stringify([...rows, ...unreadable]) : null;
  },
  read(text) {
    const rows = listIn(text);
    const places = rows.filter(isPlace);
    unreadable = rows.filter(row => !isPlace(row));
    stored = new Map(places.map(place => [idOf(place), place]));
    const known = new Map(S.saved.map(spot => [idOf(spot), spot]));
    S.saved = places.map(place => {
      const spot = known.get(idOf(place)) ?? placeholder(place);
      return spot.name === place.name ? spot : { ...spot, name: place.name };
    });
  }
};
