/** Opening and closing places. */
import { valueOf } from '@av/feed';
import { isBare, xy, type LatLon, type Spot } from '@av/pilot';
import { isWide } from '../core/size.ts';
import { S, type LaunchPage } from '../core/state.ts';
import { feed } from '../core/world.ts';
import { flyTo, inSight } from '../map/camera.ts';
import { launchesInView } from '../map/launches.ts';
import { nameAround } from '../map/near.ts';
import { launchAt, meet } from './known.ts';
import { endNaming } from './naming.ts';

/** How close the map comes to a place, and how far off it must be to come closer, pixels per unit. */
const CLOSE = 1.3;
const FAR = 0.6;

/** The page that is open, to stay on it from launch to launch. */
const openPage = (): LaunchPage | null => (S.pane === 'launch' ? (S.page as LaunchPage | null) : null);
/** What belongs to the place before does not follow to the next one. */
function letGo(): void {
  endNaming();
  S.week = false;
  S.full = null;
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
/** Opens a place that is only known by its position: a link, a search result, a tap on the ground. Waits for the ground to load. */
export function want({ lat, lon }: LatLon, name?: string, page: LaunchPage | null = null): void {
  S.want = { lat, lon, ...(name ? { name } : {}) };
  S.pane = 'launch';
  S.page = page;
  S.site = null;
  arrive();
}
/** Turns a wanted place into an open one as soon as the feed knows it. Called before every draw. */
export function arrive(): void {
  const { want: place } = S;
  if (!place) {
    /* a big screen has room for a launch from the start: the best one in view */
    if (!S.site && isWide()) S.site = launchesInView().find(({ spot }) => !isBare(spot))?.spot ?? null;
    return;
  }
  const found = launchAt(xy(place.lat, place.lon)) ?? valueOf(feed().spot(place, place.name));
  if (!found || isBare(found)) return;
  const { tall, full, sent } = S;
  const page = S.page as LaunchPage | null;
  openSpot(found.name ? found : { ...found, name: nameAround(found.at) }, page);
  S.tall = tall && page !== null;
  if (sent) S.full = full;
}

/** A saved place starts as a name and a position; its slope and winds arrive with the map around it. */
export function adopt(): void {
  if (S.saved.some(isBare)) S.saved = S.saved.map(place => (isBare(place) ? grounded(place) : place));
}
function grounded(place: Spot): Spot {
  const launch = launchAt(place.at);
  /* what is not a launch is bare ground, once the launches around it are known */
  const isGround = launch === null || place.kind === 'pin';
  const spot = launch ?? (isGround ? valueOf(feed().spot(place, place.name)) : null);
  return spot && !isBare(spot) ? { ...spot, name: place.name || spot.name } : place;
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
