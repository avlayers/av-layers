/**
 * Opens and closes full pages and panes. A pane opens over the one that is open, and closing it returns to that one as it was left: its page,
 * height, place, time and section of the map.
 */
import { valueOf } from '@av/feed';
import { isBare, type Spot } from '@av/pilot';
import { clockNow, msOf, showMoment } from './clock.ts';
import { feed } from './feed.ts';
import { completeAt, launchOfTurnpoint } from './placeat.ts';
import { inPane, isWide } from './size.ts';
import {
  assign,
  cancelRouteDrag,
  clockPlace,
  isIn3d,
  launchPage,
  S,
  shownNow,
  type FullPage,
  type LaunchPage,
  type LinkedMoment,
  type Opener,
  type Pane,
  type State
} from './state.ts';
import { wholeHour } from './time.ts';

let visit = 0;
/** A delayed gesture belongs to the view that received it. Successive edits can share that view. */
export function sameView(): () => boolean {
  const start = visit;
  const pane = inPane();
  const { page, full, isPicking, relief } = S;
  return () =>
    visit === start &&
    inPane() === pane &&
    S.page === page &&
    S.full === full &&
    S.isPicking === isPicking &&
    S.relief === relief;
}
/** A delayed command must also match its original selection. */
export function stillHere(): () => boolean {
  const current = sameView();
  const { site } = S;
  const { points, selected } = S.route;
  return () =>
    current() && S.route.points === points && S.route.selected === selected && (!site || S.site?.id === site.id);
}

export function showSection(page: typeof S.page): void {
  if (page !== S.page) visit++;
  S.page = page;
}
export function toggleLayers(): void {
  visit++;
  assign(S, { isPicking: !S.isPicking, more: null });
}
/** A shared address belongs to its recipient until the whole page stack is closed. */
export const receivingLink = (): boolean => !!S.sent || S.full === 'pickup' || S.fullHistory.includes('pickup');
export function openPage(page: FullPage): void {
  if (S.full === page) return;
  visit++;
  cancelRouteDrag();
  S.fullHistory = S.full ? [...S.fullHistory, S.full] : [];
  S.full = page;
}
export function closePage(): void {
  const before = S.fullHistory.at(-1);
  if (!before) {
    showMap();
    return;
  }
  visit++;
  S.full = before;
  S.fullHistory = S.fullHistory.slice(0, -1);
}
/** Closes all pages. */
export function showMap(): void {
  visit++;
  S.full = null;
  S.fullHistory = [];
  S.sent = null;
}

/** Only a route can start between two full hours. */
const showsRoute = (pane: Pane | null, history: readonly Opener[]): boolean =>
  pane === 'route' || history.some(opener => opener.pane === 'route' && opener.t === null);
/** Whether the open pane was opened from a route. */
export const hasRouteBelow = (): boolean => S.paneHistory.some(({ pane }) => pane === 'route');
/** How a pane opens. */
const NEW = {
  page: null,
  tall: false,
  isFolded: false,
  isPicking: false,
  extent: null,
  requested: null,
  reliefTarget: null,
  fromLaunch: false
} satisfies Partial<State>;
/** The launch of the open pane: the open one, or the one where its route or its glide starts. */
function ownLaunch(): Spot | null {
  const { pane, site, route, glide } = S;
  if (pane === 'glide') return glide.from && completeAt(glide.from.at);
  const [start] = pane === 'route' ? route.points : [];
  const launch = start ? valueOf(launchOfTurnpoint(start)) : site;
  return launch?.kind === 'launch' && !isBare(launch) ? launch : null;
}
/** Greatest number of launches that keep their own forecasts on the map. */
const MAX_VISITED = 20;
function remember(launch: Spot): void {
  const others = S.visited.filter(({ id }) => id !== launch.id);
  assign(S, { visited: [launch, ...others].slice(0, MAX_VISITED), lastSite: launch });
}
const openerFor = (pane: Pane) => S.paneHistory.findLast(opener => opener.pane === pane);
/** Shows a pane in its initial state, or none. */
function show(pane: Pane | null, paneHistory: readonly Opener[], at: number): void {
  cancelRouteDrag();
  showMap();
  /* Only the original line keeps its departure under an arrival forecast. */
  const departure = pane === 'route' && openerFor(pane)?.departure;
  if (departure && departure.points === S.route.points) {
    at = feed().clock(departure.place).t(departure.ms);
    S.linked = departure.linked;
  }
  const launch = ownLaunch();
  if (launch) remember(launch);
  /* the frame is drawn on the flat map */
  if (pane === 'frame') closeRelief();
  assign(S, { ...NEW, pane, paneHistory, t: showsRoute(pane, paneHistory) ? at : wholeHour(at) });
  if (!pane) S.site = null;
}
/** For the 3D view that opens now: it is over the open panes. */
export function putOverPanes(): void {
  const isOverRelief = false;
  const paneHistory = S.paneHistory.map(opener => ({ ...opener, shown: { ...opener.shown, isOverRelief } }));
  assign(S, { isOverRelief, paneHistory });
}
/** Whether a step back closes the 3D view: no pane has opened in it. */
export const isReliefLast = (): boolean => isIn3d() && !(S.pane && S.isOverRelief);
/** Closes the 3D view at once. */
export const closeRelief = (): void => {
  if (S.relief) visit++;
  assign(S, { relief: null, fromLaunch: false, reliefTarget: null });
};

const section = (): Opener['view'] => {
  const { x, y, k } = S.map;
  return { x, y, k };
};
/** A computed arrival uses the destination clock. Keep departure on its own clock. */
function openerOf(pane: Pane, { t, arrival }: Opening): Opener {
  const departure =
    pane === 'route' && arrival
      ? { ms: msOf(S.t), place: clockPlace(), linked: S.linked, points: S.route.points }
      : undefined;
  return {
    pane,
    shown: shownNow(),
    view: section(),
    t: t === undefined && !arrival ? null : S.t,
    ...(departure && { departure })
  };
}
/** There is one list and one route, so opening them again returns to the open one. */
const SINGLE: readonly Pane[] = ['board', 'route'];
/** The panes that stay below a new one. */
function under(pane: Pane, opening: Opening): readonly Opener[] {
  const { pane: open, paneHistory } = S;
  const all = open ? [...paneHistory, openerOf(open, opening)] : paneHistory;
  const same = SINGLE.includes(pane) ? all.findIndex(opener => opener.pane === pane) : -1;
  if (same >= 0) return all.slice(0, same);
  /* a pane replaces its like, so one step leads from the last of many launches to the map */
  return all.slice(0, all.findLastIndex(opener => opener.pane !== pane) + 1);
}
export interface Opening {
  readonly page?: LaunchPage | null;
  /** Forecast of an arrival, as an instant in UTC. */
  readonly arrival?: Pick<LinkedMoment, 'ms' | 'place'>;
  /** Its time. The pane below keeps its own. */
  readonly t?: number | undefined;
}
/** Opens a pane over the open one. */
export function openPane(pane: Pane, opening: Opening = {}): void {
  /* the pilot goes to a found place, and so does the map */
  if (S.full === 'search') S.cameFrom = null;
  else if (!S.pane) S.cameFrom = section();
  show(pane, under(pane, opening), opening.t ?? S.t);
  if (opening.arrival) showMoment({ ...opening.arrival, isExact: false });
  assign(S, { page: opening.page ?? null, isOverRelief: isIn3d() });
}
/** Closes the page of the pane. A launch then shows the picture of the hour only, and with `unfoldPages` its page again. */
export function foldPages(): void {
  assign(S, { lastPage: launchPage(S) ?? S.lastPage, tall: false });
  showSection(null);
}
export function unfoldPages(): void {
  if (!S.page) showSection(S.lastPage);
}
/** The time of a pane, expressed on the active clock for feed lookups. */
export function timeOf(pane: Pane): number {
  const opener = openerFor(pane);
  return opener?.departure ? clockNow().t(opener.departure.ms) : (opener?.t ?? S.t);
}
/** The pilot moves the map: it is not in a section of the app any more. */
export function leaveSections(): void {
  assign(S, { extent: null, cameFrom: null });
  S.paneHistory = S.paneHistory.map(opener => ({ ...opener, view: { ...opener.view, isLeft: true } }));
}
/** A glide and a cut are restored with their own pane only. Below another pane the last ones stay, for when they open again. */
function restore({ pane, shown: { glide, zone, ...shown } }: Opener): void {
  assign(S, shown);
  S.fromLaunch &&= isIn3d();
  if (pane === 'glide') S.glide = glide;
  if (pane === 'zone') S.zone = zone;
}
/** Closes the pane and returns to the one below. */
export function closePane(): void {
  const { paneHistory } = S;
  const opener = paneHistory.at(-1);
  if (!opener) {
    closeAll();
    return;
  }
  show(opener.pane, paneHistory.slice(0, -1), opener.t ?? S.t);
  restore(opener);
  S.returnsTo = opener.view;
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
