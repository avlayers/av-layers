/** The parts of an airspace, for drawings that fill it. */
import type { AirZone } from './airspace.ts';
import { inRing, type Pos } from './geo.ts';

/** Each is an outline with the holes in it. A place inside of an odd number of rings is in the zone, as for `isUnder`. */
export function areasOf({ rings }: Pick<AirZone, 'rings'>): readonly (readonly (readonly Pos[])[])[] {
  const all = rings.map(ring => ({
    ring,
    around: rings.filter(other => other !== ring && inRing(ring[0]!, other))
  }));
  return all
    .filter(({ around }) => around.length % 2 === 0)
    .map(({ ring: outline, around: { length } }) => [
      outline,
      ...all.filter(({ around }) => around.length === length + 1 && around.includes(outline)).map(({ ring }) => ring)
    ]);
}
