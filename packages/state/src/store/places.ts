/** Saved places, in the format of v1. */
import { LEGACY_PLACES_KEY, SAVED_PLACES_KEY } from '@av/versions';
import { bareSpot, placeId, validPosition, type Spot } from '@av/pilot';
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
/** A saved place whose launch or ground has not loaded yet. */
const placeholder = (place: Place): Spot =>
  bareSpot({
    id: placeId(place),
    name: place.name,
    area: '',
    lat: place.lat,
    lon: place.lon,
    kind: place.own === true ? 'pin' : 'launch'
  });
const rounded = (degrees: number): number => Math.round(degrees * 1e5) / 1e5;
const rowOf = ({ name, lat, lon, kind }: Spot): Place => ({
  name: placeName(name) || UNNAMED,
  lat: rounded(lat),
  lon: rounded(lon),
  ...(kind === 'pin' ? { own: true } : {})
});

const rows = new Rows(placeIn);
/** Stored places with all their fields, which are written back unchanged. */
let stored = new Map<string, Place>();
export const PLACES: Entry = {
  key: SAVED_PLACES_KEY,
  formerKey: LEGACY_PLACES_KEY,
  isShared: true,
  isUserData: true,
  merge: rows.merge(placeId),
  write: () => rows.write(S.saved.map(spot => ({ ...stored.get(placeId(spot)), ...rowOf(spot) }))),
  read(text) {
    const places = rows.read(text);
    stored = new Map(places.map(place => [placeId(place), place]));
    const known = new Map(S.saved.map(spot => [placeId(spot), spot]));
    S.saved = places.map(place => {
      const spot = known.get(placeId(place));
      if (!spot || (spot.kind === 'pin') !== (place.own === true)) return placeholder(place);
      return spot.name === place.name ? spot : { ...spot, name: place.name };
    });
  }
};
