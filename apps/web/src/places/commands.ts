/** Commands for places. */
import type { Pos, Spot } from '@av/pilot';
import {
  act,
  define,
  feed,
  foldPages,
  isInView,
  isLandscape,
  openPlace,
  placeText,
  positionIn,
  positionNow,
  representative,
  S,
  toast,
  unfoldPages
} from '@av/state';
import { cameraVersion, flyTo, lookAt } from '../map/camera.ts';
import { offerBelow } from '../map/tools.ts';
import { paneView } from '../parts/panes.ts';
import { retryFailedParts } from '../parts/recovery.ts';
import { isSaved, spotById } from './known.ts';
import { locate } from './locate.ts';
import { endNaming, rename, startNaming } from './naming.ts';
import { close, leave, openAt, openSpot } from './open.ts';

/** Least scale of the map at the position of the device, px per unit. */
const POSITION_SCALE = 1.6;

const showPosition = (): void => {
  const at = positionNow();
  if (at) lookAt(at, Math.max(S.map.k, POSITION_SCALE));
};
function save(spot: Spot): void {
  if (isSaved(spot)) {
    S.saved = S.saved.filter(({ id }) => id !== spot.id);
    return;
  }
  const { aloft: _aloft, ...place } = spot;
  S.saved = [place, ...S.saved];
  /* the engine of offline areas keeps the area of a star */
  feed().areas();
  if (spot.kind === 'pin') startNaming();
  else toast('star', 'Saved');
}

/** The open place, else the launch with the ring; without a launch in view the middle of the map. */
const startOfGlide = (): Pos => (openPlace(S) ?? representative())?.at ?? [S.map.x, S.map.y];
define({
  /** The start is that of the tap, also if the code of the glide has to load first. */
  glide: () => act(`glide-from:${placeText(startOfGlide())}`),
  open(id) {
    const spot = spotById(id);
    if (spot) openSpot(spot);
  },
  /** A tap on a mark opens its place. The mark of the open place closes it, or moves the map to it. */
  pin(id) {
    const spot = spotById(id);
    if (!spot) return;
    const isOpen = openPlace(S)?.id === id && !S.full;
    if (!isOpen) openSpot(spot);
    else if (isInView(spot.at)) leave();
    else flyTo(spot.at);
  },
  /** Any position on the map. */
  here(text) {
    const at = positionIn(text);
    if (at) openAt(at);
  },
  close,
  leave,
  /** Returns to the pane below, which takes the open place. */
  offer() {
    const { site } = S;
    const offer = offerBelow();
    leave();
    if (site) offer?.take(site.at);
  },
  /** One step smaller, for a tap on the handle of the pane. A pane that has only its head left gets its content back. */
  lower() {
    if (S.isPicking) S.isPicking = false;
    else if (S.tall && !isLandscape()) S.tall = false;
    else if (S.page) foldPages();
    else if (paneView(S.pane)?.folds) S.folded = !S.folded;
    else leave();
  },
  /** One step larger, and from the largest back. On a phone in landscape an open page is the largest. */
  step() {
    if (!S.page) unfoldPages();
    else if (isLandscape()) foldPages();
    else S.tall = !S.tall;
  },

  save() {
    if (S.site) save(S.site);
  },
  rename: startNaming,
  name(text) {
    if (S.site) rename(S.site, text);
  },
  named: endNaming,

  /** A recent fix first. A late one updates the dot without undoing a move or opening another place. */
  near() {
    showPosition();
    const camera = cameraVersion();
    const { pane, site, full, relief } = S;
    locate(() => {
      if (camera === cameraVersion() && pane === S.pane && site === S.site && full === S.full && relief === S.relief)
        showPosition();
    });
  },
  /** Loads again what has failed, and says what that was. */
  retry(what) {
    retryFailedParts();
    feed().retry();
    if (what) toast('refresh', what);
  }
});
