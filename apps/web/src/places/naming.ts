/** Names of saved places. */
import type { Spot } from '@av/pilot';
import { UNNAMED } from '../core/placename.ts';
import { S } from '../core/state.ts';
import { register } from './known.ts';

export function rename(spot: Spot, name: string): void {
  const now = register({ ...spot, name });
  S.site = now;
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
