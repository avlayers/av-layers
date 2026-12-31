/** The slope at a place as a launch, for a glide or a route that starts beside the listed ones. */
import { latLon, spotOn, type Pos, type Relief, type Spot } from '@av/pilot';
import { Cache } from '@av/air/cache';

const slopes = new Cache<string, Spot>(8);
/** Null if its ground is not known. A coarser relief can give another slope, so the id tells them apart. */
export function slopeAt(at: Pos, relief: Relief): Spot | null {
  const place = { ...latLon(at), id: `slope ${at.join()}`, name: '', area: '', kind: 'pin' } as const;
  const make = (): Spot | null => {
    const spot = spotOn(relief, place);
    return spot && { ...spot, id: [place.id, spot.alt, spot.faces, spot.flat].join() };
  };
  return slopes.of(place.id, make, [relief]);
}
