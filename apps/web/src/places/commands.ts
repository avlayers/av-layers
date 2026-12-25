/** What a pilot can do with places. */
import { valueOf } from '@av/feed';
import { distance, latLon, xy, type Spot } from '@av/pilot';
import { define, sorry, toast } from '../core/run.ts';
import { S } from '../core/state.ts';
import { feed, viewBox } from '../core/world.ts';
import { flyTo, inSight } from '../map/camera.ts';
import { launchesInView } from '../map/launches.ts';
import { isSaved, launchNear, spotById } from './known.ts';
import { findMe } from './me.ts';
import { endNaming, rename, startNaming } from './naming.ts';
import { close, openSpot, want } from './open.ts';

/** How close the map comes to the pilot, pixels per unit. */
const AT_ME = 1.6;
/** A station this near a launch, and at about its height, belongs to it, m. */
const STATION_M = 1300;
const STATION_UP_M = 260;

const flyToMe = (): void => {
  if (S.me) flyTo(S.me.at, Math.max(S.map.k, AT_ME));
};
function save(spot: Spot): void {
  if (isSaved(spot)) {
    S.saved = S.saved.filter(({ id }) => id !== spot.id);
    return;
  }
  S.saved = [spot, ...S.saved];
  if (spot.kind === 'pin') startNaming();
  else toast('star');
}
function copy(text: string): void {
  const { clipboard } = navigator as { readonly clipboard?: Clipboard };
  if (!clipboard) sorry('copy');
  else
    clipboard.writeText(text).then(
      () => toast('copy'),
      () => sorry('copy')
    );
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
    const isOpen = S.pane === 'launch' && S.site?.id === id && !S.full;
    if (!isOpen) openSpot(spot);
    else if (inSight(spot.at)) close();
    else flyTo(spot.at);
  },
  /** Anywhere at all: the same pane for bare ground as for a launch. */
  here(text) {
    const [x = NaN, y = NaN] = text.split(',').map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const launch = launchNear([x, y]);
    if (launch) openSpot(launch);
    else want(latLon([x, y]));
  },
  /** A wind station opens the launch it stands at. */
  station(id) {
    const seen = (valueOf(feed().stations(viewBox())) ?? []).find(({ station }) => station.id === id);
    if (!seen) return;
    const { lat, lon, name, z } = seen.station;
    const belongs = ({ at, alt }: Spot): boolean =>
      distance(at, xy(lat, lon)) < STATION_M && Math.abs(alt - (z ?? alt)) < STATION_UP_M;
    const launch = launchesInView().find(({ spot }) => belongs(spot))?.spot;
    if (launch) openSpot(launch, 'live');
    else want({ lat, lon }, name, 'live');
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
    if (S.site) save(S.site);
  },
  rename: startNaming,
  name(text) {
    if (S.site) rename(S.site, text);
  },
  named: endNaming,

  /** To the last known position at once, and on to the one the phone finds now. */
  near() {
    flyToMe();
    findMe(flyToMe);
  },
  retry: () => feed().retry(),
  copy
});
