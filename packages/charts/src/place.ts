/** The ground of a place: its terrain, or a plain slope until that is known. */
import { groundCut, latLon, type Relief, type Spot } from '@av/pilot';
import type { Place } from '@av/air';

/** A launch over a valley at this height, until the heights of its ground have loaded. */
const slopeOver = (valley: number, alt: number): Pick<Place, 'front' | 'back'> => ({
  front: [
    [-2500, Math.min(valley, alt)],
    [0, alt]
  ],
  back: [
    [0, alt],
    [900, alt]
  ]
});
/** `valley` is about as low as the ground in front of the launch, m above the sea. */
export function placeFor(spot: Spot, relief: Relief | null, valley: number): Place {
  const { name, alt, faces, flat, sectors, guessed } = spot;
  return {
    name,
    ...latLon(spot.at),
    kind: flat ? 'field' : 'slope',
    launch: alt,
    faces,
    ...(flat ? {} : { sectors, guessed }),
    ...((relief && !flat && groundCut(relief, spot)) || slopeOver(valley, alt))
  };
}
