/** Opening, closing, naming and keeping places. */
import { valueOf } from '@av/feed';
import { distance, isBare, latLon, xy, type LatLon, type Pos, type Spot } from '@av/pilot';
import { flyTo, inSight } from '../map/camera.ts';
import { nameAround } from '../map/near.ts';
import { launchesInView } from '../map/scene.tsx';
import { act, define, render, sorry, toast } from './run.ts';
import { S, type LaunchPage } from './state.ts';
import { isWide } from '../shell/size.ts';
import { UNNAMED } from './store.ts';
import { feed, viewBox } from './world.ts';

/** Every place the app has met, so a command can name it by id. */
const met = new Map<string, Spot>();
const meet = (spot: Spot): Spot => {
  met.set(spot.id, spot);
  return spot;
};
export function spotById(id: string): Spot | null {
  return (
    (S.site?.id === id ? S.site : null) ??
    S.saved.find(spot => spot.id === id) ??
    launchesInView().find(({ spot }) => spot.id === id)?.spot ??
    met.get(id) ??
    null
  );
}
/** A launch under the finger wins over the bare ground beside it. */
const FINGER_PX = 23;
const SAME_M = 80;
const CLOSE = 1.3;
const FAR = 0.6;
function launchNear(at: Pos): Spot | null {
  let best: Spot | null = null;
  let least = FINGER_PX / S.map.k;
  for (const { spot } of launchesInView()) {
    const d = Math.hypot(spot.at[0] - at[0], spot.at[1] - at[1]);
    if (d < least) {
      least = d;
      best = spot;
    }
  }
  return best;
}

function clear(): void {
  endNaming();
  S.week = false;
  S.full = null;
  S.want = null;
  S.probe = null;
  S.frame = null;
  S.stand = false;
}
export function openSpot(
  spot: Spot,
  page: LaunchPage | null = S.pane === 'launch' ? (S.page as LaunchPage | null) : null
): void {
  if (isBare(spot)) {
    clear();
    want(spot, spot.name, page);
    return;
  }
  const far = S.full !== null || S.pane === 'board' || S.map.k < FAR;
  clear();
  S.site = meet(spot);
  S.pane = 'launch';
  S.page = page;
  if (!page) S.tall = false;
  if (far || !inSight(spot.at)) flyTo(spot.at, far ? Math.max(S.map.k, CLOSE) : S.map.k);
}
/** Opens a place that is only known by its position: a link, a search result, a tap on the ground. Waits for the ground to load. */
export function want(place: LatLon, name?: string, page: LaunchPage | null = null): void {
  S.want = { lat: place.lat, lon: place.lon, ...(name ? { name } : {}) };
  S.pane = 'launch';
  S.page = page;
  S.site = null;
  arrive();
}
/** The launch that stands at a place. */
const launchAt = (at: Pos): Spot | null =>
  (valueOf(feed().launches([at[0] - 4, at[1] - 4, at[0] + 4, at[1] + 4])) ?? []).find(
    spot => distance(spot.at, at) < SAME_M
  ) ?? null;
/** Turns a wanted place into an open one as soon as the feed knows it. Called before every draw. */
export function arrive(): void {
  const { want: place } = S;
  /* a big screen has room for a launch from the start: the best one in view */
  if (!place && !S.site && isWide()) S.site = launchesInView().find(({ spot }) => !isBare(spot))?.spot ?? null;
  if (!place) return;
  const found = launchAt(xy(place.lat, place.lon)) ?? valueOf(feed().spot(place, place.name));
  if (found && !isBare(found)) {
    const page = S.page as LaunchPage | null;
    const { tall, full, sent } = S;
    openSpot(found.name ? found : { ...found, name: nameAround(found.at) }, page);
    S.tall = tall && page !== null;
    if (sent) S.full = full;
  }
}

/** A saved place starts as a name and a position; its slope and winds arrive with the map around it. */
export function adopt(): void {
  if (!S.saved.some(isBare)) return;
  S.saved = S.saved.map(place => {
    if (!isBare(place)) return place;
    const [x, y] = place.at;
    const found =
      launchAt(place.at) ??
      (place.kind === 'pin' || valueOf(feed().launches([x - 4, y - 4, x + 4, y + 4]))
        ? valueOf(feed().spot(place, place.name))
        : null);
    return found && !isBare(found) ? { ...found, name: place.name || found.name } : place;
  });
}

function close(): void {
  endNaming();
  S.pane = S.page = null;
  S.want = null;
  S.week = S.tall = false;
  S.zone = null;
  S.probe = null;
  S.frame = null;
}
define({
  open(id) {
    const spot = spotById(id);
    if (spot) openSpot(spot);
  },
  /** A tap on a mark: the open one lets go, or comes back into sight. */
  pin(id) {
    const spot = spotById(id);
    if (!spot) return;
    if (S.pane === 'launch' && S.site?.id === id && !S.full) {
      if (inSight(spot.at)) close();
      else flyTo(spot.at);
      return;
    }
    openSpot(spot);
  },
  /** Anywhere at all: the same pane for bare ground as for a launch. */
  here(text) {
    const [x = NaN, y = NaN] = text.split(',').map(Number);
    const at: Pos = [x, y];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const launch = launchNear(at);
    if (launch) openSpot(launch);
    else want(latLon(at));
  },
  close,
  /** One stop down: what the small bar on top of the pane does when it is tapped instead of pulled. */
  lower() {
    if (S.tall) S.tall = false;
    else if (S.pane === 'launch' && S.page) {
      S.page = null;
      S.week = false;
    } else close();
  },
  /** And up: the picture, the day, everything; from the top back down. */
  step() {
    if (!S.page) S.page = 'sky';
    else S.tall = !S.tall;
  },
  save() {
    const spot = S.site;
    if (!spot) return;
    if (S.saved.some(one => one.id === spot.id)) {
      S.saved = S.saved.filter(one => one.id !== spot.id);
      return;
    }
    S.saved = [spot, ...S.saved];
    if (spot.kind === 'pin') act('rename');
    else toast('star');
  },
  rename() {
    S.naming = true;
    S.toast = null;
    setTimeout(() => {
      const field = document.querySelector<HTMLInputElement>('[data-type="name"]');
      field?.focus({ preventScroll: true });
      field?.select();
    }, 60);
  },
  name(text) {
    if (S.site) rename(S.site, text);
  },
  named: endNaming,
  near() {
    if (S.me) {
      flyTo(S.me, Math.max(S.map.k, 1.6));
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      sorry('near');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        S.me = xy(coords.latitude, coords.longitude);
        flyTo(S.me, Math.max(S.map.k, 1.6));
        render();
      },
      () => sorry('near'),
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 }
    );
  },
  retry() {
    feed().retry();
  },
  copy(text) {
    const { clipboard } = navigator as { readonly clipboard?: Clipboard };
    if (clipboard)
      clipboard.writeText(text).then(
        () => toast('copy'),
        () => sorry('copy')
      );
    else sorry('copy');
  },
  station(id) {
    const seen = (valueOf(feed().stations(viewBox())) ?? []).find(({ station }) => station.id === id);
    if (!seen) return;
    const at = xy(seen.station.lat, seen.station.lon);
    const launch = launchesInView().find(
      ({ spot }) => distance(spot.at, at) < 1300 && Math.abs(spot.alt - (seen.station.z ?? spot.alt)) < 260
    )?.spot;
    if (launch) openSpot(launch, 'live');
    else want(seen.station, seen.station.name, 'live');
  }
});
function endNaming(): void {
  if (S.naming && S.site && !S.site.name.trim()) rename(S.site, UNNAMED);
  S.naming = false;
}
function rename(spot: Spot, name: string): void {
  const now = meet({ ...spot, name });
  S.site = now;
  S.saved = S.saved.map(one => (one.id === spot.id ? now : one));
}
