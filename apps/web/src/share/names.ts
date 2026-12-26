/** Names for the ends of a flight. */
import { valueOf } from '@av/feed';
import { latLon, type Pos } from '@av/pilot';
import { feed } from '../core/feed.ts';
import { nameAround } from '../map/near.ts';

export const endName = (at: Pos): string => valueOf(feed().spot(latLon(at)))?.name || nameAround(at);
