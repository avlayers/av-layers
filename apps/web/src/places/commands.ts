/** Commands for places. */
import { valueOf } from '@av/feed';
import { distance, latLon, xy, type Spot } from '@av/pilot';
import { feed } from '../core/feed.ts';
import { closePane } from '../core/navigation.ts';
import { define, positionIn, toast, toastError } from '../core/run.ts';
import { openPlace, S } from '../core/state.ts';
import { viewBox } from '../core/view.ts';
import { flyTo, inSight, lookAt } from '../map/camera.ts';
import { launchesInView } from '../map/launches.ts';
import { isSaved, launchNear, spotById } from './known.ts';
import { locate } from './locate.ts';
import { endNaming, rename, startNaming } from './naming.ts';
import { close, openSpot, requestPlace } from './open.ts';

/** Least scale of the map at the position of the device, px per unit. */
const POSITION_SCALE = 1.6;
/** Greatest distance and difference in height between a launch and its station, m. */
const STATION_M = 1300;
const STATION_UP_M = 260;

const showPosition = (): void => {
  if (S.me) lookAt(S.me.at, Math.max(S.map.k, POSITION_SCALE));
};
function save(spot: Spot): void {
  if (isSaved(spot)) {
    S.saved = S.saved.filter(({ id }) => id !== spot.id);
    return;
  }
  S.saved = [spot, ...S.saved];
  if (spot.kind === 'pin') startNaming();
  else toast('star', 'Saved');
}
function copy(text: string): void {
  const { clipboard } = navigator as { readonly clipboard?: Clipboard };
  const fail = (): void => toastError('copy', 'Not copied');
  if (clipboard) clipboard.writeText(text).then(() => toast('copy', 'Copied'), fail);
  else fail();
}

define({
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
    else if (inSight(spot.at)) close();
    else flyTo(spot.at);
  },
  /** Any position on the map. */
  here(text) {
    const at = positionIn(text);
    if (!at) return;
    const launch = launchNear(at);
    if (launch) openSpot(launch);
    else requestPlace(latLon(at));
  },
  /** A wind station opens its launch, or else its place. */
  station(id) {
    const seen = (valueOf(feed().stations(viewBox())) ?? []).find(({ station }) => station.id === id);
    if (!seen) return;
    const { lat, lon, name, z } = seen.station;
    const belongs = ({ at, alt }: Spot): boolean =>
      distance(at, xy(lat, lon)) < STATION_M && Math.abs(alt - (z ?? alt)) < STATION_UP_M;
    const launch = launchesInView().find(({ spot }) => belongs(spot))?.spot;
    if (launch) openSpot(launch, 'live');
    else requestPlace({ lat, lon }, name, 'live');
  },
  close,
  /** Back to the pane that this one was opened from. */
  leave() {
    endNaming();
    closePane();
  },
  /** One step smaller, for a tap on the handle of the pane. */
  lower() {
    if (S.tall) S.tall = false;
    else if (S.pane === 'launch' && S.page) {
      S.page = null;
      S.week = false;
    } else close();
  },
  /** One step larger, and from the full screen back. */
  step() {
    if (!S.page) S.page = 'sky';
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
  retry: () => feed().retry(),
  copy
});
