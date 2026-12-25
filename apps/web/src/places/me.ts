/** Where the pilot stands, or stood when the phone last knew. */
import { xy } from '@av/pilot';
import { render } from '../core/frames.ts';
import { sorry } from '../core/run.ts';
import { S } from '../core/state.ts';

const NOWHERE = 'The phone does not say where you are';
const FIX: PositionOptions = { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 };
/** Asks the phone once; `done` runs before the next draw. */
export function findMe(done: () => void): void {
  const { geolocation } = navigator as { readonly geolocation?: Geolocation };
  if (!geolocation) {
    sorry('near', NOWHERE);
    return;
  }
  geolocation.getCurrentPosition(
    ({ coords, timestamp }) => {
      S.me = { at: xy(coords.latitude, coords.longitude), ms: timestamp };
      done();
      render();
    },
    () => sorry('near', NOWHERE),
    FIX
  );
}
