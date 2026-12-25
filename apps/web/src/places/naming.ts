/** Names of the places a pilot keeps. */
import type { Spot } from '@av/pilot';
import { focusLater } from '../core/focus.ts';
import { S } from '../core/state.ts';
import { UNNAMED } from '../core/store/index.ts';
import { meet } from './known.ts';

export function rename(spot: Spot, name: string): void {
  const now = meet({ ...spot, name });
  S.site = now;
  S.saved = S.saved.map(one => (one.id === spot.id ? now : one));
}
export function startNaming(): void {
  S.naming = true;
  S.toast = null;
  focusLater('[data-type="name"]');
}
export function endNaming(): void {
  if (S.naming && S.site && !S.site.name.trim()) rename(S.site, UNNAMED);
  S.naming = false;
}
