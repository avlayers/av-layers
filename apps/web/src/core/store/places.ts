/** Saved places, in the format of v1. */
import { bareSpot, validPosition, type Spot } from '@av/pilot';
import { placeName, UNNAMED } from '../placename.ts';
import { S } from '../state.ts';
import { fieldsOf, Rows, type Entry } from './storage.ts';

interface Place {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  /** Any place on the map, not a listed launch. */
  readonly own?: true;
}
function placeIn(row: unknown): Place | null {
  const { name, lat, lon } = fieldsOf(row);
  if (typeof name !== 'string' || typeof lat !== 'number' || typeof lon !== 'number') return null;
  return validPosition(lat, lon) && (row as Place);
}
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
  name: placeName(name) || UNNAMED,
  lat: rounded(lat),
  lon: rounded(lon),
  ...(kind === 'pin' ? { own: true } : {})
});

const rows = new Rows(placeIn);
/** Stored places with all their fields, which are written back unchanged. */
let stored = new Map<string, Place>();
export const PLACES: Entry = {
  key: 'av.places.v1',
  formerKey: 'preview-favorite-sites',
  isShared: true,
  isUserData: true,
  write: () => rows.write(S.saved.map(spot => ({ ...stored.get(idOf(spot)), ...placeOf(spot) }))),
  read(text) {
    const places = rows.read(text);
    stored = new Map(places.map(place => [idOf(place), place]));
    const known = new Map(S.saved.map(spot => [idOf(spot), spot]));
    S.saved = places.map(place => {
      const spot = known.get(idOf(place)) ?? placeholder(place);
      return spot.name === place.name ? spot : { ...spot, name: place.name };
    });
  }
};
