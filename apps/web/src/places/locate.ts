/** The position of the device. */
import { MINUTE_MS } from '@av/air/math';
import { xy } from '@av/pilot';
import { render } from '../core/frames.ts';
import { toast } from '../core/run.ts';
import { S } from '../core/state.ts';

const FAILED = 'Location unavailable';
const OPTIONS: PositionOptions = { enableHighAccuracy: true, timeout: 12_000, maximumAge: MINUTE_MS };
/** Requests the position once. `done` runs before the next draw. */
export function locate(done: () => void): void {
  const { geolocation } = navigator as { readonly geolocation?: Geolocation };
  if (!geolocation) {
    toast('near', FAILED);
    return;
  }
  geolocation.getCurrentPosition(
    ({ coords, timestamp }) => {
      S.me = { at: xy(coords.latitude, coords.longitude), ms: timestamp };
      done();
      render();
    },
    () => toast('near', FAILED),
    OPTIONS
  );
}
