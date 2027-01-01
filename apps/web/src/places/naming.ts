/** Names of saved places. */
import type { Spot } from '@av/pilot';
import { S, UNNAMED } from '@av/state';
import { selectPlace } from './known.ts';

export function rename(spot: Spot, name: string): void {
  const now = { ...spot, name };
  selectPlace(now);
  S.saved = S.saved.map(one => (one.id === spot.id ? now : one));
}
export function startNaming(): void {
  S.naming = true;
  S.message = null;
}
export function endNaming(): void {
  if (S.naming && S.site && !S.site.name.trim()) rename(S.site, UNNAMED);
  S.naming = false;
}
