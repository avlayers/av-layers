/** Opens and closes full pages and panes. Closing one returns to the one it was opened from. */
import { strictest } from '@av/pilot';
import { assign, S, type FullPage, type LaunchPage, type Pane } from './state.ts';
import { nearestHour } from './time.ts';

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
/**
 * Closes all pages. The limits from a shared forecast are replaced by those of the pilot. Without any the stricter ones apply, so that a
 * shared no does not become a yes.
 */
export function showMap(): void {
  S.full = null;
  S.fullHistory = [];
  if (!S.sent) return;
  S.limits = S.hasLimits ? S.sent.own : strictest(S.sent.own, S.limits);
  S.sent = null;
}
interface Opening {
  readonly page?: LaunchPage | null;
  /** The current pane returns when this one is closed. */
  readonly over?: boolean;
}
function show(pane: Pane | null, page: LaunchPage | null, paneHistory: readonly Pane[]): void {
  showMap();
  /* only a route can start between two full hours */
  const t = pane === 'route' || paneHistory.includes('route') ? S.t : nearestHour(S.t);
  const closed = { week: false, tall: false, models: false, frame: null, requested: null, looksAt: null };
  assign(S, { pane, page, paneHistory, t, ...closed });
}
/** Opens a pane in its initial state, or none. */
export function openPane(pane: Pane | null, { page = null, over = false }: Opening = {}): void {
  const { pane: before, paneHistory } = S;
  const opener = over && before ? [...paneHistory, before] : [];
  show(pane, page, pane === before ? paneHistory : opener);
}
/** Closes the pane and returns to the one it was opened from. */
export function closePane(): void {
  const { paneHistory } = S;
  show(paneHistory.at(-1) ?? null, null, paneHistory.slice(0, -1));
}
