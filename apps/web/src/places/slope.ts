/** The slope at a place as a launch, for a glide or a route that starts beside the listed ones. */
import { latLon, spotOn, type Pos, type Relief, type Spot } from '@av/pilot';
import { Cache } from '@av/sky/cache';

const slopes = new Cache<string, Spot>(8);
/** Null if its ground is not known. */
export function slopeAt(at: Pos, relief: Relief): Spot | null {
  const place = { ...latLon(at), id: `slope ${at.join()}`, name: '', area: '', kind: 'pin' } as const;
  return slopes.of(place.id, () => spotOn(relief, place), [relief]);
}
