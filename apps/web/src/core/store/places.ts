/** Saved places, in the form both apps read. */
import { bareSpot, type Spot } from '@av/pilot';
import { readList, write, type Shelf } from './shelf.ts';

const KEY = 'av.places.v1';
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
/** Everything the phone had with a place, so what only the old app keeps there survives. */
const before = new Map<string, object>();

const isPlace = ({ name, lat, lon }: Partial<Record<keyof Place, unknown>>): boolean =>
  typeof name === 'string' &&
  typeof lat === 'number' &&
  typeof lon === 'number' &&
  Math.abs(lat) <= 85 &&
  Math.abs(lon) <= 180;
/** A saved place before its launch or its ground has loaded: the name and the position are enough to list it. */
const standIn = ({ name, lat, lon, own }: Place): Spot =>
  bareSpot({
    id: `${lat.toFixed(5)},${lon.toFixed(5)}`,
    name,
    area: '',
    lat,
    lon,
    kind: own === true ? 'pin' : 'launch'
  });
const rounded = (degrees: number): number => Math.round(degrees * 1e5) / 1e5;
const placeOf = ({ name, lat, lon, kind }: Spot): Place => ({
  name: name.trim().slice(0, LONGEST) || UNNAMED,
  lat: rounded(lat),
  lon: rounded(lon),
  ...(kind === 'pin' ? { own: true } : {})
});

export const readPlaces = (shelf: Shelf | null): readonly Spot[] =>
  readList(shelf, KEY)
    .filter(isPlace)
    .map(place => {
      const spot = standIn(place as unknown as Place);
      before.set(spot.id, place);
      return spot;
    });
export function writePlaces(shelf: Shelf | null, spots: readonly Spot[]): void {
  if (!spots.length && !readList(shelf, KEY).length) return;
  write(shelf, KEY, JSON.stringify(spots.map(spot => ({ ...before.get(spot.id), ...placeOf(spot) }))));
}
export const forgetPlaces = (shelf: Shelf | null): void => write(shelf, KEY, null);
