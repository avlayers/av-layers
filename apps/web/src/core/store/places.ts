/** Saved places, in the form both apps read. */
import { bareSpot, type Spot } from '@av/pilot';
import { S } from '../state.ts';
import { fieldsOf, listIn, type Entry } from './shelf.ts';

const LONGEST = 60;
/** A place its pilot never named. The old app throws a place without a name away. */
export const UNNAMED = 'My place';
interface Place {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  /** Bare ground the pilot picked, not a listed launch. */
  readonly own?: true;
}
const isPlace = (value: unknown): value is Place => {
  const { name, lat, lon } = fieldsOf(value);
  const isNumber = typeof lat === 'number' && typeof lon === 'number';
  return typeof name === 'string' && isNumber && Math.abs(lat) <= 85 && Math.abs(lon) <= 180;
};
const idOf = ({ lat, lon }: Pick<Place, 'lat' | 'lon'>): string => `${lat.toFixed(5)},${lon.toFixed(5)}`;
/** A saved place before its launch or its ground has loaded: the name and the position are enough to list it. */
const standIn = (place: Place): Spot =>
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

/** All the phone had with a place, and rows this app cannot read: both stay for the app that wrote them. */
let before = new Map<string, Place>();
let strange: readonly unknown[] = [];
export const PLACES: Entry = {
  key: 'av.places.v1',
  formerKey: 'preview-favorite-sites',
  isShared: true,
  isPrecious: true,
  write() {
    const rows = S.saved.map(spot => ({ ...before.get(idOf(spot)), ...placeOf(spot) }));
    return rows.length || before.size || strange.length ? JSON.stringify([...rows, ...strange]) : null;
  },
  read(text) {
    const rows = listIn(text);
    const places = rows.filter(isPlace);
    strange = rows.filter(row => !isPlace(row));
    before = new Map(places.map(place => [idOf(place), place]));
    /* what is known of a place already stays */
    const known = new Map(S.saved.map(spot => [idOf(spot), spot]));
    S.saved = places.map(place => {
      const spot = known.get(idOf(place)) ?? standIn(place);
      return spot.name === place.name ? spot : { ...spot, name: place.name };
    });
  }
};
