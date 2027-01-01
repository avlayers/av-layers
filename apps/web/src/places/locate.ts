/** The position of the device. */
import { MINUTE_MS } from '@av/air/math';
import { xy } from '@av/pilot';
import { update, S, toast } from '@av/state';

const FAILED = 'Location unavailable';
const OPTIONS: PositionOptions = { enableHighAccuracy: true, timeout: 12_000, maximumAge: MINUTE_MS };
let request = 0;
/** Requests the position once. `done` runs before the next draw. */
export function locate(done: () => void): void {
  const id = ++request;
  const { geolocation } = navigator as { readonly geolocation?: Geolocation };
  if (!geolocation) {
    toast('near', FAILED);
    return;
  }
  geolocation.getCurrentPosition(
    ({ coords, timestamp }) => {
      if (id !== request) return;
      update(S, { me: { at: xy(coords.latitude, coords.longitude), ms: timestamp } });
      done();
    },
    () => {
      if (id === request) toast('near', FAILED);
    },
    OPTIONS
  );
}
