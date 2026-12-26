/** Names for the ends of a flight. */
import { valueOf } from '@av/feed';
import { boxAround, distance, latLon, type Pos } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { feed } from '../core/feed.ts';
import { nameAround } from '../map/near.ts';

/** The end of a flight has the name of a landing field this close to it, m. */
const FIELD_M = 1500;
export function endName(at: Pos): string {
  const fields = valueOf(feed().landings(boxAround(at, FIELD_M))) ?? [];
  const field = minBy(fields, one => distance(one.at, at));
  if (field && distance(field.at, at) < FIELD_M) return field.name;
  return valueOf(feed().spot(latLon(at)))?.name || nameAround(at);
}
