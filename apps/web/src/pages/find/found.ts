/** The search results for the typed text. */
import type { Found, Reading } from '@av/feed';
import { latLon, type Pos } from '@av/pilot';
import { feed } from '../../core/feed.ts';
import { S } from '../../core/state.ts';

/** The nearest results come first: near the pilot, or else near the centre of the map. */
export const searchCentre = (): Pos => S.me?.at ?? [S.map.x, S.map.y];
export const foundNow = (): Reading<readonly Found[]> => feed().find(S.query, latLon(searchCentre()));
