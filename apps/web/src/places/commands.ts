/** Commands for places. */
import type { Pos, Spot } from '@av/pilot';
import { feed } from '../core/feed.ts';
import { foldPages, unfoldPages } from '../core/navigation.ts';
import { act, define, positionIn, toast } from '../core/run.ts';
import { isLandscape } from '../core/size.ts';
import { openPlace, S } from '../core/state.ts';
import { isInView } from '../core/view.ts';
import { flyTo, lookAt } from '../map/camera.ts';
import { offerBelow } from '../map/tools.ts';
import { paneView } from '../parts/panes.ts';
import { isSaved, launchNear, spotById } from './known.ts';
import { locate } from './locate.ts';
import { endNaming, rename, startNaming } from './naming.ts';
import { close, leave, openAt, openSpot } from './open.ts';

/** Least scale of the map at the position of the device, px per unit. */
const POSITION_SCALE = 1.6;

const showPosition = (): void => {
  if (S.me) lookAt(S.me.at, Math.max(S.map.k, POSITION_SCALE));
};
function save(spot: Spot): void {
  if (isSaved(spot)) {
    S.saved = S.saved.filter(({ id }) => id !== spot.id);
    return;
  }
  const { aloft: _aloft, ...place } = spot;
  S.saved = [place, ...S.saved];
  if (spot.kind === 'pin') startNaming();
  else toast('star', 'Saved');
}
const copy =
  (what: string) =>
  (text: string): void => {
    const { clipboard } = navigator as { readonly clipboard?: Clipboard };
    const fail = (): void => toast('copy', 'Copy failed');
    if (clipboard) clipboard.writeText(text).then(() => toast('copy', `${what} copied`), fail);
    else fail();
  };

/** Without an open launch a glide starts at one this close to the centre of the map, px. */
const MIDDLE_PX = 150;
/** The open place, the launch that was open last, or the one in the middle of the map; else the middle itself. */
function startOfGlide(): Pos {
  const { lastSite, map } = S;
  const centre = [map.x, map.y] as const;
  const last = lastSite && isInView(lastSite.at) ? lastSite : null;
  return (openPlace(S) ?? last ?? launchNear(centre, MIDDLE_PX))?.at ?? centre;
}
define({
  /** The start is that of the tap, also if the code of the glide has to load first. */
  glide: () => act(`glide-from:${startOfGlide().join()}`),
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

  /** Moves the map to the last known position, then to the current one. */
  near() {
    showPosition();
    locate(showPosition);
  },
  /** Loads again what has failed, and says what that was. */
  retry(what) {
    feed().retry();
    if (what) toast('refresh', what);
  },
  'copy-link': copy('Link'),
  'copy-gps': copy('Coordinates')
});
