/** Opens and closes full pages and panes. Closing one returns to the one it was opened from. */
import { assign, S, type FullPage, type LaunchPage, type Opener, type Pane } from './state.ts';
import { wholeHour } from './time.ts';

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
/** Closes all pages. */
export function showMap(): void {
  S.full = null;
  S.fullHistory = [];
  S.sent = null;
}
export interface Opening {
  readonly page?: LaunchPage | null;
  /** The current pane returns when this one is closed. */
  readonly over?: boolean;
  /** Its time. The pane below keeps its own. */
  readonly t?: number;
}
/** Only a route can start between two full hours. */
const showsRoute = (pane: Pane | null, history: readonly Opener[]): boolean =>
  pane === 'route' || history.some(opener => opener.pane === 'route' && opener.t === null);
/** These panes draw on the flat map, so the 3D view closes. */
const ON_THE_MAP: ReadonlySet<Pane | null> = new Set(['zone', 'frame']);
function show(pane: Pane | null, page: LaunchPage | null, paneHistory: readonly Opener[], at: number): void {
  showMap();
  if (ON_THE_MAP.has(pane)) closeRelief();
  const t = showsRoute(pane, paneHistory) ? at : wholeHour(at);
  const closed = { week: false, tall: false, models: false, frame: null, requested: null, looksAt: null };
  assign(S, { pane, page, paneHistory, t, ...closed });
}
/** Closes the 3D view at once. */
export const closeRelief = (): void => {
  assign(S, { relief: null, fromLaunch: false, looksAt: null });
};
/** Opens a pane in its initial state, or none. */
export function openPane(pane: Pane | null, { page = null, over = false, t }: Opening = {}): void {
  const { pane: before, paneHistory } = S;
  const opener = over && before ? [...paneHistory, { pane: before, t: t === undefined ? null : S.t }] : [];
  show(pane, page, pane === before ? paneHistory : opener, t ?? S.t);
}
/** Closes the pane and returns to the one it was opened from. */
export function closePane(): void {
  const { paneHistory } = S;
  const opener = paneHistory.at(-1);
  show(opener?.pane ?? null, null, paneHistory.slice(0, -1), opener?.t ?? S.t);
}
