/** Checks for airspace: at a place, on the way, and in reach of the lift. */
import { isClosed, isRestrictive, limitsOver, meetsGround, type AirZone } from '../airspace.ts';
import { care, FINE, no, unchecked, unknown, type Judgement } from './judge.ts';

/** Airspace that is met: closed, with permission only, none, or not known. */
export function zoneCheck(zone: Pick<AirZone, 'kind'> | null | undefined): Judgement {
  if (zone === undefined) return unchecked('air-unchecked');
  if (zone === null) return FINE;
  return isClosed(zone) ? no('airspace') : care('airspace');
}

/** Lift that ends this close below a zone counts as reaching it, m. */
const NEAR = 100;
/**
 * A zone over a place, for a pilot in the lift there. `grounds` are heights of the ground below the zone, m. `top` is the top of the lift,
 * null without lift and undefined if it is not known.
 */
export function reachCheck(zone: AirZone, grounds: readonly number[], top: number | null | undefined): Judgement {
  if (!isRestrictive(zone)) return FINE;
  if (isClosed(zone) || grounds.some(ground => meetsGround(zone, ground))) return zoneCheck(zone);
  if (top === undefined) return unknown('missing');
  const floor = Math.min(...grounds.map(ground => limitsOver(zone, ground)[0]));
  return top !== null && top > floor - NEAR ? zoneCheck(zone) : FINE;
}
