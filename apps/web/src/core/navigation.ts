/**
 * Opens and closes full pages and panes. A pane opens over the one that is open, and closing it returns to that one as it was left: its page,
 * height, place, time and section of the map.
 */
import { isWide } from './size.ts';
import { assign, drawsOnMap, isPicker, S, type FullPage, type LaunchPage, type Opener, type Pane } from './state.ts';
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

/** Only a route can start between two full hours. */
const showsRoute = (pane: Pane | null, history: readonly Opener[]): boolean =>
  pane === 'route' || history.some(opener => opener.pane === 'route' && opener.t === null);
/** How a pane opens. */
const NEW = {
  ...{ page: null, tall: false, folded: false, models: false },
  ...{ frame: null, requested: null, looksAt: null }
};
/** Shows a pane in its initial state, or none. */
function show(pane: Pane | null, paneHistory: readonly Opener[], at: number): void {
  showMap();
  if (drawsOnMap(pane)) closeRelief();
  assign(S, { ...NEW, pane, paneHistory, t: showsRoute(pane, paneHistory) ? at : wholeHour(at) });
}
/** Closes the 3D view at once. */
export const closeRelief = (): void => {
  assign(S, { relief: null, fromLaunch: false, looksAt: null });
};

const section = ({ map: { x, y, k } } = S): Opener['view'] => ({ x, y, k });
/** How the open pane is left. `t` is its time if it keeps it. */
function openerOf(pane: Pane, t: number | null): Opener {
  const { page, tall, folded, span, site, glide, zone } = S;
  return { pane, shown: { page, tall, folded, span, site, glide, zone }, view: section(), t };
}
/** There is one list and one route, so opening them again returns to the open one. */
const SINGLE: readonly Pane[] = ['board', 'route'];
/** Most places that stay below the open one. */
const MAX_PLACES = 8;
/** The places below a new one, which is not among them. In the wide layout, where all marks stay visible, a launch replaces the last one. */
function placesBelow(all: readonly Opener[], id: string | undefined): readonly Opener[] {
  const start = all.findLastIndex(({ pane }) => pane !== 'launch') + 1;
  if (isWide()) return all.slice(0, start);
  const others = all.slice(start).filter(({ shown: { site } }) => site !== null && site.id !== id);
  return [...all.slice(0, start), ...others.slice(-MAX_PLACES)];
}
/** The panes that stay below a new one. */
function under(pane: Pane, { id, t }: Opening): readonly Opener[] {
  const { pane: open, paneHistory } = S;
  /* a picker does not stay, and of all panes only a launch opens over its like */
  const stays = open !== null && !isPicker(open) && (open !== pane || pane === 'launch');
  const all = stays ? [...paneHistory, openerOf(open, t === undefined ? null : S.t)] : paneHistory;
  if (pane === 'launch') return placesBelow(all, id);
  const same = SINGLE.includes(pane) ? all.findIndex(opener => opener.pane === pane) : -1;
  return same < 0 ? all : all.slice(0, same);
}
export interface Opening {
  readonly page?: LaunchPage | null;
  /** Its time. The pane below keeps its own. */
  readonly t?: number | undefined;
  /** The place of a launch. */
  readonly id?: string;
}
/** Opens a pane over the open one. */
export function openPane(pane: Pane, opening: Opening = {}): void {
  /* the pilot goes to a found place, and so does the map */
  if (S.full === 'search') S.cameFrom = null;
  else if (!S.pane) S.cameFrom = section();
  show(pane, under(pane, opening), opening.t ?? S.t);
  S.page = opening.page ?? null;
}
/** Whether a pane is below the used one. */
export const hasBelow = (): boolean => S.paneHistory.length > (isPicker(S.pane) ? 1 : 0);
/** The time of a pane, also while another one with its own time is open over it. */
export const timeOf = (pane: Pane): number => S.paneHistory.findLast(opener => opener.pane === pane)?.t ?? S.t;
/** The pilot moves the map: it is not in a section of the app any more. */
export function leaveSections(): void {
  assign(S, { frame: null, cameFrom: null });
  S.paneHistory = S.paneHistory.map(opener => ({ ...opener, view: { ...opener.view, isLeft: true } }));
}
/** Closes the pane and returns to the one below, or to the place that was open before. */
export function closePane(): void {
  const { pane, paneHistory } = S;
  const opener = paneHistory.at(-1);
  if (!opener) {
    closeAll();
    return;
  }
  show(opener.pane, paneHistory.slice(0, -1), opener.t ?? S.t);
  assign(S, opener.shown);
  /* a picker works on the map as it is */
  if (!isPicker(pane)) S.returnsTo = opener.view;
}
/** Closes the pane with all places that were open in it. */
export function dismissPane(): void {
  const { pane, paneHistory } = S;
  S.paneHistory = paneHistory.slice(0, paneHistory.findLastIndex(opener => opener.pane !== pane) + 1);
  closePane();
}
/** In the wide layout the list is beside the map, so its pane closes. */
export function moveList(): void {
  const isList = ({ pane }: Pick<Opener, 'pane'>): boolean => pane === 'board';
  if (!isWide() || !(S.pane === 'board' || S.paneHistory.some(isList))) return;
  if (S.pane === 'board') closePane();
  assign(S, { hasList: true, paneHistory: S.paneHistory.filter(opener => !isList(opener)) });
}
/** Closes all panes. The map returns to its section from before them. */
export function closeAll(): void {
  const { cameFrom } = S;
  show(null, [], S.t);
  assign(S, { returnsTo: cameFrom, cameFrom: null });
}
