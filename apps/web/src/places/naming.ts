/** Names of saved places. A new name is a draft until it is done, and Escape or Back keeps the old one. */
import type { Spot } from '@av/pilot';
import { update, S, UNNAMED } from '@av/state';
import { selectPlace } from './known.ts';

function rename(spot: Spot, name: string): void {
  const now = { ...spot, name };
  selectPlace(now);
  update(S, { saved: S.saved.map(one => (one.id === spot.id ? now : one)) });
}
export function startNaming(): void {
  if (S.site) update(S, { naming: { name: S.site.name }, message: null });
}
/** Typed in the field, which shows only while naming. */
export const draftName = (name: string): void => update(S, { naming: { name } });
/** Saves the draft: on Done or Enter, and when another place opens or the pane closes. An empty name is saved as UNNAMED. */
export function endNaming(): void {
  const { naming, site } = S;
  if (!naming) return;
  const name = naming.name.trim() ? naming.name : UNNAMED;
  if (site && name !== site.name) rename(site, name);
  update(S, { naming: null });
}
/** Ends naming without saving the draft: Escape and Back. */
export const undoName = (): void => update(S, { naming: null });
