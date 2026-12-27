/** Opens and closes places. */
import { valueOf } from '@av/feed';
import { isBare, latLon, xy, type LatLon, type Pos, type Spot } from '@av/pilot';
import { feed } from '../core/feed.ts';
import { closeAll, closePane, openPane, type Opening } from '../core/navigation.ts';
import { launchAt, requestedPlace } from '../core/placeat.ts';
import { act } from '../core/run.ts';
import { inPane } from '../core/size.ts';
import { assign, isIn3d, launchPage, S, type RequestedPlace } from '../core/state.ts';
import { isInView } from '../core/view.ts';
import { flyTo, inSight } from '../map/camera.ts';
import { nameAround } from '../map/near.ts';
import { mapHour } from '../map/tools.ts';
import { isSaved, launchNear, register } from './known.ts';
import { endNaming } from './naming.ts';

/** Scale of the map at an opened place, and the scale below which the map zooms in, px per unit. */
export const PLACE_SCALE = 1.3;
const FAR = 0.6;

/** Opens the pane of a place on the open page. Over a route it has its own time, the hour of the map, and the route keeps its start. */
function openLaunch({ page = launchPage(S), t }: Opening): void {
  const isOverRoute = S.pane === 'route';
  const tall = S.tall && page !== null;
  /* the next launch is read at the height that was touched in the charts of this one */
  const probe = S.pane === 'launch' ? S.probe : null;
  endNaming();
  if (t !== undefined && !isOverRoute) S.t = t;
  openPane('launch', isOverRoute ? { page, t: t ?? mapHour() } : { page });
  assign(S, { tall, probe });
}
export function openSpot(spot: Spot, opening: Opening = {}): void {
  if (isBare(spot)) {
    requestPlace(spot, { name: spot.name, ...opening });
    return;
  }
  const isFar = S.full !== null || S.pane === 'board' || S.map.k < FAR;
  const isAside = isIn3d() && !isInView(spot.at);
  openLaunch(opening);
  S.site = register(spot);
  if (isAside) act('relief-aim');
  if (isFar) flyTo(spot.at, Math.max(S.map.k, PLACE_SCALE));
  else if (!inSight(spot.at)) flyTo(spot.at, S.map.k);
}
interface Request extends Opening {
  readonly name?: string | undefined;
  /** A wing over the place, m above the sea. The values of its pane are at this height. */
  readonly aloft?: number;
}
/** Opens a place by its position. The pane shows it once the feed has loaded it. */
export function requestPlace({ lat, lon }: LatLon, { name, aloft, ...opening }: Request = {}): void {
  openLaunch(opening);
  S.requested = { lat, lon, ...(name ? { name } : {}), ...(aloft === undefined ? {} : { aloft }) };
  assign(S, { site: null, probe: aloft ?? null });
  const at = xy(lat, lon);
  if (!inSight(at)) flyTo(at, S.map.k);
  updatePlace();
}
/** Opens a position on the map: the launch there, or the place itself. */
export function openAt(at: Pos, opening?: Request): void {
  const launch = launchNear(at);
  if (launch) openSpot(launch, opening);
  else requestPlace(latLon(at), opening);
}
/** Opens the requested place once it has loaded. */
function openRequested(place: RequestedPlace): void {
  const found = valueOf(requestedPlace(place));
  if (!found) return;
  S.requested = null;
  const { aloft } = place;
  const name = found.name || nameAround(found.at);
  S.site = register({ ...found, name, ...(aloft === undefined ? {} : { aloft }) });
}
/** Fills in the terrain of a listed launch, including a saved one, or adopts a launch at an opened pin. */
function findLaunch(site: Spot): void {
  if (!isBare(site) && (site.kind !== 'pin' || isSaved(site))) return;
  const launch = valueOf(launchAt(site.at));
  if (launch && !isBare(launch))
    S.site = register(site.aloft === undefined ? launch : { ...launch, aloft: site.aloft });
}
/** Updates the open place with new data. Called before every draw. */
export function updatePlace(): void {
  if (S.requested) openRequested(S.requested);
  else if (S.site) findLaunch(S.site);
}

/** Adds the ground and the wind directions to saved places, which are stored with name and position only. Only their list needs them. */
export function completeSaved(): void {
  if (S.pane !== 'board' && !S.hasList) return;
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
/** One step back: from the layer picker over a pane, to the pane below, or to the map. */
export function leave(): void {
  endNaming();
  if (inPane() === 'layers') S.isPicking = false;
  else closePane();
}
