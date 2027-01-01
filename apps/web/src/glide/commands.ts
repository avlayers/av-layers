/** Commands of the glide pane. */
import { valueOf } from '@av/feed';
import { GLIDE_HEIGHTS_M, isReached, latLon, routeLine, xy, type GlideMap, type Pos, type Spot } from '@av/pilot';
import {
  act,
  beforeDraw,
  completeAt,
  define,
  isSamePlace,
  launchAt,
  NEW_GLIDE,
  openPane,
  openPlace,
  placeText,
  positionIn,
  requestedPlace,
  S
} from '@av/state';
import { flyTo } from '../map/camera.ts';
import { requestPlace } from '../places/open.ts';
import { glideGoal, reachNow } from './search.ts';
import { glideStart } from './start.ts';
import { moveWing } from './wing.ts';

function heightAt(spot: Spot | null): number {
  if (!spot) return GLIDE_HEIGHTS_M.pin;
  return spot.flat ? GLIDE_HEIGHTS_M.winch : GLIDE_HEIGHTS_M.slope;
}
interface Start {
  readonly at: Pos;
  /** Its launch, if it is one. */
  readonly spot: Spot | null;
  /** m above the ground. */
  readonly height: number;
  /** UTC forecast at arrival from a route. */
  readonly arrivalMs?: number;
}
/** Whether the last glide was from this start. The settings of a link end with its glide. */
function isAgain(at: Pos): boolean {
  const { from, wing } = S.glide;
  return from !== null && !wing && isSamePlace(from.at, at);
}
/** Opens the range from a start, with the goal of the last glide from there. The pane below keeps its own glide. */
function openGlide({ at, spot, height, arrivalMs }: Start): void {
  const { glide } = S;
  const goal = isAgain(at) ? glide.goal : null;
  openPane('glide', arrivalMs === undefined ? {} : { arrival: { place: latLon(at), ms: arrivalMs } });
  const last = glide.wing ? NEW_GLIDE : glide;
  S.glide = { ...last, from: { at, spot }, startHeight: height, goal, along: null, still: false };
  S.extent = { points: () => edgeOf(reachNow()), pad: 26, max: 2.6 };
}
/** From the open place, a launch, or a position over any other place. */
function openAt(at: Pos): void {
  const { glide, requested } = S;
  const site = openPlace(S);
  const spot = site && isSamePlace(site.at, at) ? site : completeAt(at);
  const isSame = isAgain(at);
  if (requested && isSamePlace(xy(requested.lat, requested.lon), at)) {
    openGlide({ at, spot: null, height: GLIDE_HEIGHTS_M.slope });
    S.glide.from = { at, spot: null, pending: requested };
  } else openGlide({ at, spot, height: heightAt(spot ?? valueOf(launchAt(at))) });
  /* also with its height, but always with the wind of the forecast */
  if (isSame) S.glide = { ...glide, still: false };
}

// A selected pin can still resolve to a tow field. An explicit height or a moved start ends the lookup.
beforeDraw(() => {
  const { from } = S.glide;
  if (S.pane !== 'glide' || !from?.pending || launchAt(from.at).state !== 'ready') return;
  // The glide can already know the ground. A pin must never overwrite a saved closure.
  const start = glideStart()?.spot;
  const spot = start?.closed ? start : (valueOf(requestedPlace(from.pending)) ?? start);
  if (!spot) return;
  S.glide.from = { at: from.at, spot };
  S.glide.startHeight = heightAt(spot);
});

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
/** Scale of the map at the start of a glide from a route, px per unit. */
const AT_GLIDE = 1.5;
define({
  /** `x,y`: from a launch or a place. `x,y;height;arrivalMs`: from a place on the open route, m above the ground, at the time there. */
  'glide-from'(text) {
    const [place = '', height, arrivalMs] = text.split(';');
    const raw = positionIn(place);
    if (!raw) return;
    const at = routeLine([raw])[0]!;
    if (height === undefined) openAt(at);
    else {
      openGlide({ at, spot: null, height: Number(height), arrivalMs: Number(arrivalMs) });
      flyTo(at, AT_GLIDE);
    }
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
