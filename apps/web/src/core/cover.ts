/** The pages that cover everything. One opens over the other; back goes to the one before, and from the first one to the map. */
import { S, type FullPage, type Pane } from './state.ts';

export function cover(page: FullPage): void {
  if (S.full === page) return;
  S.trail = S.full ? [...S.trail, S.full] : [];
  S.full = page;
}
export function uncover(): void {
  const before = S.trail.at(-1);
  if (!before) {
    toMap();
    return;
  }
  S.full = before;
  S.trail = S.trail.slice(0, -1);
}
/** Past all of them. A sent link was checked against the limits of whoever sent it; on the map the reader's own hold. */
export function toMap(): void {
  S.full = null;
  S.trail = [];
  if (!S.sent) return;
  Object.assign(S, S.sent.own);
  S.sent = null;
}
/** A pane as it starts: low, without the page, the week or the view of the one before, and with nothing over the map. */
export function openPane(pane: Pane): void {
  toMap();
  Object.assign(S, { pane, page: null, week: false, tall: false, frame: null });
}
