/** Opens and closes places. */
import { ready, valueOf, type Reading } from '@av/feed';
import { isBare, latLon, xy, type LatLon, type Pos, type Spot } from '@av/pilot';
import { bestFirst } from '../core/assessment.ts';
import { feed } from '../core/feed.ts';
import { openPane, type Opening } from '../core/navigation.ts';
import { isWide } from '../core/size.ts';
import { act } from '../core/run.ts';
import { assign, isIn3d, launchPage, S } from '../core/state.ts';
import { isInView } from '../core/view.ts';
import { flyTo, inSight } from '../map/camera.ts';
import { launchesInView } from '../map/launches.ts';
import { nameAround } from '../map/near.ts';
import { isSaved, launchAt, launchNear, register } from './known.ts';
import { endNaming } from './naming.ts';

/** Scale of the map at an opened place, and the scale below which the map zooms in, px per unit. */
export const PLACE_SCALE = 1.3;
const FAR = 0.6;

/** Opens the pane of a launch. An open page keeps its height. */
function openLaunch(opening: Opening): void {
  const tall = S.tall && (opening.page ?? null) !== null;
  endNaming();
  openPane('launch', opening);
  assign(S, { tall, fromLaunch: false });
}
/** Opens a place on the current page. */
export function openSpot(spot: Spot, opening?: Opening): void {
  const here = { page: launchPage(S), ...opening };
  if (isBare(spot)) {
    requestPlace(spot, { name: spot.name, ...here });
    return;
  }
  const isFar = S.full !== null || S.pane === 'board' || S.map.k < FAR;
  const isAside = isIn3d() && !isInView(spot.at);
  openLaunch(here);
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
  openLaunch(opening);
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
/** The launch at a requested place, or the place itself. A launch without its ground has the state of that. */
export function requestedPlace(place: NonNullable<typeof S.requested>): Reading<Spot> {
  const launch = launchAt(xy(place.lat, place.lon));
  if (launch.state === 'loading') return launch;
  const known = valueOf(launch);
  return known && !isBare(known) ? ready(known) : feed().spot(place, place.name);
}
/** Opens the requested place once it has loaded. */
function openRequested(place: NonNullable<typeof S.requested>): void {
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
/** The wide layout opens the best launch in view, once all are assessed. */
function showBest(): void {
  const launches = launchesInView();
  if (launches.some(({ assessment }) => assessment.call.waiting)) return;
  S.site = launches.filter(({ spot }) => !isBare(spot)).toSorted(bestFirst)[0]?.spot ?? null;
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

export function close(): void {
  endNaming();
  openPane(null);
}
