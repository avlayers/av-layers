/** Opens and closes places. */
import { valueOf } from '@av/feed';
import { isBare, latLon, placeId, type LatLon, type Pos, type Spot } from '@av/pilot';
import { bestFirst } from '../core/assessment.ts';
import { feed } from '../core/feed.ts';
import { closeAll, closePane, dismissPane, openPane, type Opening } from '../core/navigation.ts';
import { launchAt, requestedPlace } from '../core/placeat.ts';
import { isWide } from '../core/size.ts';
import { act } from '../core/run.ts';
import { assign, isIn3d, launchPage, S, usedPane, type RequestedPlace } from '../core/state.ts';
import { isInView } from '../core/view.ts';
import { flyTo, inSight } from '../map/camera.ts';
import { launchesInView } from '../map/launches.ts';
import { nameAround } from '../map/near.ts';
import { mapHour } from '../map/tools.ts';
import { isSaved, launchNear, register } from './known.ts';
import { endNaming } from './naming.ts';

/** Scale of the map at an opened place, and the scale below which the map zooms in, px per unit. */
export const PLACE_SCALE = 1.3;
const FAR = 0.6;

/** Opens the pane of a place on the open page. Over a route it has the hour of the map, and the route keeps its start. */
function openLaunch(id: string, opening: Opening): void {
  const here: Opening = { id, page: launchPage(S), ...opening };
  const tall = S.tall && here.page !== null;
  endNaming();
  openPane('launch', usedPane(S) === 'route' ? { t: mapHour(), ...here } : here);
  assign(S, { tall, fromLaunch: false });
}
export function openSpot(spot: Spot, opening: Opening = {}): void {
  if (isBare(spot)) {
    requestPlace(spot, { name: spot.name, ...opening });
    return;
  }
  const isFar = S.full !== null || S.pane === 'board' || S.map.k < FAR;
  const isAside = isIn3d() && !isInView(spot.at);
  openLaunch(spot.id, opening);
  S.site = register(spot);
  if (isAside) act('relief-aim');
  if (isFar) flyTo(spot.at, Math.max(S.map.k, PLACE_SCALE));
  else if (!inSight(spot.at)) flyTo(spot.at, S.map.k);
}
interface Request extends Opening {
  readonly name?: string | undefined;
}
/** Opens a place by its position. The pane shows it once the feed has loaded it. */
export function requestPlace({ lat, lon }: LatLon, { name, ...opening }: Request = {}): void {
  openLaunch(placeId({ lat, lon }), opening);
  S.requested = { lat, lon, ...(name ? { name } : {}) };
  S.site = null;
  updatePlace();
}
/** Opens a position on the map: the launch there, or the place itself. */
export function openAt(at: Pos, opening?: Opening): void {
  const launch = launchNear(at);
  if (launch) openSpot(launch, opening);
  else requestPlace(latLon(at), opening);
}
/** Opens the requested place once it has loaded. */
function openRequested(place: RequestedPlace): void {
  const found = valueOf(requestedPlace(place));
  if (!found) return;
  S.requested = null;
  S.site = register(found.name ? found : { ...found, name: nameAround(found.at) });
  if (!inSight(found.at)) flyTo(found.at, S.map.k);
}
/** Replaces an opened position by the launch there once the launches have loaded. */
function findLaunch(site: Spot): void {
  const launch = site.kind === 'pin' && !isSaved(site) ? valueOf(launchAt(site.at)) : null;
  if (launch && !isBare(launch)) S.site = register(launch);
}
/** The wide layout opens the best launch in view, once all are assessed: one whose mark is not under the buttons, if there is one. */
function showBest(): void {
  const launches = launchesInView();
  if (launches.some(({ assessment }) => assessment.call.waiting)) return;
  const best = launches.filter(({ spot }) => !isBare(spot)).toSorted(bestFirst);
  S.site = (best.find(({ spot }) => inSight(spot.at)) ?? best[0])?.spot ?? null;
}
/** Updates the open place with new data. Called before every draw. */
export function updatePlace(): void {
  if (S.requested) openRequested(S.requested);
  else if (S.site) findLaunch(S.site);
  else if (isWide()) showBest();
}

/** Adds the ground and the wind directions to saved places, which are stored with name and position only. Only their list needs them. */
export function completeSaved(): void {
  if (S.pane !== 'board' && !isWide()) return;
  if (S.saved.some(isBare)) S.saved = S.saved.map(place => (isBare(place) ? completed(place) : place));
}
/** Keeps the saved name and position, also if the launch is not in the list any more. */
function completed(place: Spot): Spot {
  const launch = launchAt(place.at);
  if (launch.state !== 'ready') return place;
  const spot = launch.value ?? valueOf(feed().spot(place, place.name));
  if (!spot || isBare(spot)) return place;
  const { id, lat, lon, at, kind } = place;
  return { ...spot, id, lat, lon, at, kind, name: place.name || spot.name };
}

/** Closes all panes. */
export function close(): void {
  endNaming();
  closeAll();
}
/** One step back: to the place that was open before, to the pane below, or to the map. */
export function leave(): void {
  endNaming();
  closePane();
}
/** Back to the pane below the open place, or to the map. */
export function dismiss(): void {
  endNaming();
  dismissPane();
}
