/** Opens and closes full pages and panes. Closing a page returns to the one it was opened from. */
import { S, type FullPage, type Pane } from './state.ts';

export function openPage(page: FullPage): void {
  if (S.full === page) return;
  S.fullHistory = S.full ? [...S.fullHistory, S.full] : [];
  S.full = page;
}
export function closePage(): void {
  const before = S.fullHistory.at(-1);
  if (!before) {
    showMap();
    return;
  }
  S.full = before;
  S.fullHistory = S.fullHistory.slice(0, -1);
}
/** Closes all pages. The limits from a shared forecast are replaced by those of the pilot. */
export function showMap(): void {
  S.full = null;
  S.fullHistory = [];
  if (!S.sent) return;
  Object.assign(S, S.sent.own);
  S.sent = null;
}
/** Opens a pane in its initial state. */
export function openPane(pane: Pane): void {
  showMap();
  Object.assign(S, { pane, page: null, week: false, tall: false, frame: null });
}
