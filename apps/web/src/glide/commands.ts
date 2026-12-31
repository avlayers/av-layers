/** Commands of the glide pane. */
import { latLon, routeLine, type Pos } from '@av/pilot';
import { act, define, placeText, positionIn, S } from '@av/state';
import { glideGoal, glideStart, startGlide } from '@av/state/glide';
import { requestPlace } from '../places/open.ts';
import { moveWing } from './wing.ts';

/** Length of a new route without a goal, world units to the north. */
const NORTH = 40;
define({
  /** `x,y`: from a launch or a place. `x,y;height;t`: from a place on the open route, m above the ground, at the time there. */
  'glide-from'(text) {
    const [place = '', height, t] = text.split(';');
    const raw = positionIn(place);
    if (!raw) return;
    const at = routeLine([raw])[0]!;
    startGlide(at, height === undefined ? undefined : { height: Number(height), t: Number(t) });
  },
  /** The forecast at the goal itself, also with a launch close to it. */
  'glide-goal'() {
    const { goal } = S.glide;
    if (goal) requestPlace(latLon(goal));
  },
  'glide-tune'() {
    S.glide.tuned = !S.glide.tuned;
  },
  'glide-wind'() {
    S.glide.still = !S.glide.still;
  },
  /** Puts the wing at a distance from the start, m. */
  'glide-at': metres => moveWing(Number(metres)),
  /** Puts the wing back to the start. */
  'glide-rest'() {
    S.glide.along = null;
  },
  'glide-route'() {
    const start = glideStart();
    if (!start) return;
    const goal: Pos = glideGoal() ?? [start.at[0], start.at[1] - NORTH];
    act(`route-set:${placeText(start.at)};${placeText(goal)}`);
  }
});
/** Puts the wing back for a step back. False if it is there already. */
export function deselect(): boolean {
  if (S.glide.along === null) return false;
  S.glide.along = null;
  return true;
}
