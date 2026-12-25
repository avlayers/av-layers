/** The position of the device. */
import { xy } from '@av/pilot';
import { render } from '../core/frames.ts';
import { toastError } from '../core/run.ts';
import { S } from '../core/state.ts';

const FAILED = "Can't find your position";
const OPTIONS: PositionOptions = { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 };
/** Requests the position once. `done` runs before the next draw. */
export function locate(done: () => void): void {
  const { geolocation } = navigator as { readonly geolocation?: Geolocation };
  if (!geolocation) {
    toastError('near', FAILED);
    return;
  }
  geolocation.getCurrentPosition(
    ({ coords, timestamp }) => {
      S.me = { at: xy(coords.latitude, coords.longitude), ms: timestamp };
      done();
      render();
    },
    () => toastError('near', FAILED),
    OPTIONS
  );
}
