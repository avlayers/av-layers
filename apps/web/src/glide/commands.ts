/** Commands of the glide pane. */
import { distance, isBare, isReached, latLon, type GlideMap, type Pos, type Spot } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { openPane } from '../core/navigation.ts';
import { act, define, positionIn } from '../core/run.ts';
import { NEW_GLIDE, openPlace, S } from '../core/state.ts';
import { viewScale } from '../core/view.ts';
import { launchesInView } from '../map/launches.ts';
import { requestPlace } from '../places/open.ts';
import { glideGoal, reachNow } from './search.ts';
import { glideStart } from './start.ts';
import { moveWing } from './wing.ts';

/** Without an open launch a glide starts at one this close to the centre of the map, px. */
const NEAR = 150;
/** Heights above the ground at the start, m: from a slope, after a winch launch, and over any other place. */
const OFF_SLOPE = 10;
const OFF_WINCH = 400;
const OVER_GROUND = 300;
function launchInMiddle(): Spot | null {
  const { x, y } = S.map;
  const away = ({ at }: Spot): number => Math.hypot(at[0] - x, at[1] - y) * viewScale();
  const launches = launchesInView()
    .map(({ spot }) => spot)
    .filter(spot => !isBare(spot));
  const nearest = minBy(launches, away);
  return nearest && away(nearest) < NEAR ? nearest : null;
}
function heightAt(spot: Spot | null): number {
  if (!spot) return OVER_GROUND;
  return spot.flat ? OFF_WINCH : OFF_SLOPE;
}
interface Start {
  readonly at: Pos;
  /** Its launch, if it is one. */
  readonly spot: Spot | null;
  /** m above the ground. */
  readonly height: number;
  /** The time there, if it is not the open one. */
  readonly t?: number;
}
/** Two starts this close together are the same, m. */
const SAME_M = 20;
/** Whether the last glide was from this start. The settings of a link end with its glide. */
function isAgain(at: Pos): boolean {
  const { from, wing } = S.glide;
  return from !== null && !wing && distance(from.at, at) < SAME_M;
}
/** Opens the range from a start, with the goal of the last glide from there. The pane below keeps its own glide. */
function openGlide({ at, spot, height, t }: Start): void {
  const { glide } = S;
  const goal = isAgain(at) ? glide.goal : null;
  openPane('glide', { t });
  const last = glide.wing ? NEW_GLIDE : glide;
  S.glide = { ...last, from: { at, spot }, startHeight: height, goal, along: null, still: false };
  S.extent = { points: () => edgeOf(reachNow()), pad: 26, max: 2.6 };
}
function open(): void {
  const { map, glide } = S;
  const spot = openPlace(S) ?? launchInMiddle();
  const at: Pos = spot?.at ?? [map.x, map.y];
  const isSame = isAgain(at);
  openGlide({ at, spot, height: heightAt(spot) });
  /* also with its height, but always with the wind of the forecast */
  if (isSame) S.glide = { ...glide, still: false };
}

/** Every so many cells of the reach are enough for its extent. */
const EVERY = 7;
function edgeOf(map: GlideMap | null): readonly Pos[] | null {
  if (!map) return null;
  const { at, side, cell, reach } = map;
  const { height, ground } = reach;
  const { n } = ground;
  const seen: Pos[] = [];
  for (let k = 0; k < height.length; k += EVERY)
    if (isReached(height[k]!)) seen.push([at[0] + ((k % n) - side) * cell, at[1] + (Math.floor(k / n) - side) * cell]);
  return seen;
}

/** Length of a new route without a goal, world units to the north. */
const NORTH = 40;
define({
  glide: open,
  /** `x,y;height;t`: from a place on the open route, m above the ground, at the time there. */
  'glide-from'(text) {
    const [place = '', height, t] = text.split(';');
    const at = positionIn(place);
    if (at) openGlide({ at, spot: null, height: Number(height), t: Number(t) });
  },
  /** The forecast at the goal itself, also with a launch close to it. */
  'glide-goal'() {
    const { goal } = S.glide;
    if (goal) requestPlace(latLon(goal));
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
    act(`route-set:${start.at.join()};${goal.join()}`);
  }
});
