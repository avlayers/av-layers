/** Opening and closing places. */
import { valueOf } from '@av/feed';
import { isBare, xy, type LatLon, type Spot } from '@av/pilot';
import { toMap } from '../core/cover.ts';
import { isWide } from '../core/size.ts';
import { S, type LaunchPage } from '../core/state.ts';
import { feed } from '../core/world.ts';
import { flyTo, inSight } from '../map/camera.ts';
import { launchesInView } from '../map/launches.ts';
import { nameAround } from '../map/near.ts';
import { isSaved, launchAt, meet } from './known.ts';
import { endNaming } from './naming.ts';

/** How close the map comes to a place, and how far off it must be to come closer, pixels per unit. */
const CLOSE = 1.3;
const FAR = 0.6;

/** The page that is open, to stay on it from launch to launch. */
const openPage = (): LaunchPage | null => (S.pane === 'launch' ? (S.page as LaunchPage | null) : null);
/** What belongs to the place before does not follow to the next one. */
function letGo(): void {
  endNaming();
  toMap();
  S.week = false;
  S.want = null;
  S.frame = null;
  S.stand = false;
}
export function openSpot(spot: Spot, page: LaunchPage | null = openPage()): void {
  if (isBare(spot)) {
    letGo();
    want(spot, spot.name, page);
    return;
  }
  const isFar = S.full !== null || S.pane === 'board' || S.map.k < FAR;
  letGo();
  S.site = meet(spot);
  S.pane = 'launch';
  S.page = page;
  if (!page) S.tall = false;
  if (isFar) flyTo(spot.at, Math.max(S.map.k, CLOSE));
  else if (!inSight(spot.at)) flyTo(spot.at, S.map.k);
}
/** Opens a place that is only known by its position: a link, a search result, a tap on the ground. It arrives once the feed knows it. */
export function want({ lat, lon }: LatLon, name?: string, page: LaunchPage | null = null): void {
  S.want = { lat, lon, ...(name ? { name } : {}) };
  S.pane = 'launch';
  S.page = page;
  S.site = null;
  arrive();
}
/** Fills the pane of a wanted place as soon as the feed knows it, unless the pilot has gone on to something else. */
function receive(place: NonNullable<typeof S.want>): void {
  if (S.pane !== 'launch') {
    S.want = null;
    return;
  }
  const at = xy(place.lat, place.lon);
  const launch = launchAt(at);
  if (launch.state === 'loading') return;
  const found = valueOf(launch) ?? valueOf(feed().spot(place, place.name));
  if (!found || isBare(found)) return;
  S.want = null;
  S.site = meet(found.name ? found : { ...found, name: nameAround(found.at) });
  if (!inSight(at)) flyTo(at, S.map.k);
}
/** Bare ground turns out to be a launch when the list of them comes late. */
function recognize(site: Spot): void {
  const launch = site.kind === 'pin' && !isSaved(site) ? valueOf(launchAt(site.at)) : null;
  if (launch && !isBare(launch)) S.site = meet(launch);
}
/** A big screen has room for a launch from the start: the best one in view, once all of them are judged. */
function showBest(): void {
  const launches = launchesInView();
  if (launches.some(({ look }) => look.call.waiting)) return;
  S.site = launches.find(({ spot }) => !isBare(spot))?.spot ?? null;
}
/** Brings the open place up to what the feed knows. Called before every draw. */
export function arrive(): void {
  if (S.want) receive(S.want);
  else if (S.site) recognize(S.site);
  else if (isWide()) showBest();
}

/** A saved place starts as a name and a position; its slope and winds arrive with the map around it. */
export function adopt(): void {
  if (S.saved.some(isBare)) S.saved = S.saved.map(place => (isBare(place) ? grounded(place) : place));
}
/** The place stays what and where the pilot saved it, also when its launch has left the list. */
function grounded(place: Spot): Spot {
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
  S.want = null;
  S.week = false;
  S.tall = false;
  S.zone = null;
  S.frame = null;
}
