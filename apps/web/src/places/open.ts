/** Opens and closes places. */
import { valueOf } from '@av/feed';
import { isBare, xy, type LatLon, type Spot } from '@av/pilot';
import { feed } from '../core/feed.ts';
import { showMap } from '../core/navigation.ts';
import { isWide } from '../core/size.ts';
import { launchPage, S, type LaunchPage } from '../core/state.ts';
import { flyTo, inSight } from '../map/camera.ts';
import { launchesInView } from '../map/launches.ts';
import { nameAround } from '../map/near.ts';
import { isSaved, launchAt, register } from './known.ts';
import { endNaming } from './naming.ts';

/** Scale of the map at an opened place, and the scale below which the map zooms in, px per unit. */
const PLACE_SCALE = 1.3;
const FAR = 0.6;

function resetPlace(): void {
  endNaming();
  showMap();
  S.week = false;
  S.requested = null;
  S.frame = null;
  S.fromLaunch = false;
}
/** Opens a place on the current page. */
export function openSpot(spot: Spot, page: LaunchPage | null = launchPage(S)): void {
  if (isBare(spot)) {
    resetPlace();
    requestPlace(spot, spot.name, page);
    return;
  }
  const isFar = S.full !== null || S.pane === 'board' || S.map.k < FAR;
  resetPlace();
  S.site = register(spot);
  S.pane = 'launch';
  S.page = page;
  if (!page) S.tall = false;
  if (isFar) flyTo(spot.at, Math.max(S.map.k, PLACE_SCALE));
  else if (!inSight(spot.at)) flyTo(spot.at, S.map.k);
}
/** Opens a place by its position. The pane shows it once the feed has loaded it. */
export function requestPlace({ lat, lon }: LatLon, name?: string, page: LaunchPage | null = null): void {
  S.requested = { lat, lon, ...(name ? { name } : {}) };
  S.pane = 'launch';
  S.page = page;
  S.site = null;
  updatePlace();
}
/** Opens the requested place once it has loaded, unless another pane is open by then. */
function openRequested(place: NonNullable<typeof S.requested>): void {
  if (S.pane !== 'launch') {
    S.requested = null;
    return;
  }
  const at = xy(place.lat, place.lon);
  const launch = launchAt(at);
  if (launch.state === 'loading') return;
  const found = valueOf(launch) ?? valueOf(feed().spot(place, place.name));
  if (!found || isBare(found)) return;
  S.requested = null;
  S.site = register(found.name ? found : { ...found, name: nameAround(found.at) });
  if (!inSight(at)) flyTo(at, S.map.k);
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
  S.site = launches.find(({ spot }) => !isBare(spot))?.spot ?? null;
}
/** Updates the open place with new data. Called before every draw. */
export function updatePlace(): void {
  if (S.requested) openRequested(S.requested);
  else if (S.site) findLaunch(S.site);
  else if (isWide()) showBest();
}

/** Adds the ground and the wind directions to saved places, which are stored with name and position only. */
export function completeSaved(): void {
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
  S.pane = null;
  S.page = null;
  S.requested = null;
  S.week = false;
  S.tall = false;
  S.zone = null;
  S.frame = null;
}
