/** Commands of the glide pane. */
import { valueOf } from '@av/feed';
import {
  GLIDE_HEIGHTS_M,
  isBare,
  isReached,
  latLon,
  placeId,
  routeLine,
  type GlideMap,
  type Pos,
  type Spot
} from '@av/pilot';
import {
  update,
  act,
  beforeDraw,
  define,
  feed,
  launchAt,
  NEW_GLIDE,
  openPane,
  placeText,
  positionIn,
  selectedPlace,
  S
} from '@av/state';
import { announce } from './announce.ts';
import { flyTo } from '../map/camera.ts';
import { requestPlace } from '../places/open.ts';
import { glideGoal, reachNow } from './search.ts';
import { glideStart, savedClosure } from './start.ts';
import { moveWing } from './wing.ts';

function heightAt(spot: Spot | null): number {
  if (!spot) return GLIDE_HEIGHTS_M.pin;
  return spot.flat ? GLIDE_HEIGHTS_M.winch : GLIDE_HEIGHTS_M.slope;
}
type Origin = NonNullable<typeof S.glide.from>;
/** Use the link coordinates. Neighbouring launches can have different restrictions. */
const startId = ({ at, spot }: Origin): string => placeId(spot ?? latLon(at));
/** A listed height can precede the terrain that distinguishes a tow field from a slope. */
function fromPlace(at: Pos): Origin {
  const place = selectedPlace(S);
  const selected = place && placeId(place) === placeId(latLon(at));
  const spot = selected ? S.site : valueOf(launchAt(at));
  const pending = spot && isBare(spot) ? spot : selected && S.requested;
  if (pending) return { at, spot, pending };
  return { at, spot: spot?.kind === 'pin' ? (savedClosure(at) ?? spot) : spot };
}
/** Keep the goal and height on reopening a glide. A route supplies its own height and arrival instant. */
function openGlide(at: Pos, height?: number, arrivalMs?: number): void {
  const last = S.glide.wing ? NEW_GLIDE : S.glide;
  const from = height === undefined ? fromPlace(at) : { at, spot: null };
  const again = last.from && startId(last.from) === startId(from);
  openPane('glide', arrivalMs === undefined ? {} : { arrival: { place: latLon(at), ms: arrivalMs } });
  if (again && height === undefined && !last.from?.pending)
    update(S, { glide: { ...last, from: { at, spot: from.spot }, still: false } });
  else {
    const startHeight = height ?? (from.pending ? GLIDE_HEIGHTS_M.slope : heightAt(from.spot));
    update(S, { glide: { ...last, from, startHeight, goal: again ? last.goal : null, along: null, still: false } });
  }
  update(S, { extent: { points: () => edgeOf(reachNow()), pad: 26, max: 2.6 } });
}

// An explicit height or a moved start ends the lookup.
beforeDraw(() => {
  const { from } = S.glide;
  if (S.pane !== 'glide' || !from?.pending) return;
  const { at, pending } = from;
  const listed = launchAt(at);
  if (listed.state !== 'ready' || (listed.value && isBare(listed.value))) return;
  // A pin can use the glide's own terrain, but must never overwrite a saved closure.
  const spot = listed.value ?? savedClosure(at) ?? valueOf(feed().spot(pending, pending.name)) ?? glideStart()?.spot;
  if (!spot) return;
  update(S.glide, { from: { at, spot }, startHeight: heightAt(spot) });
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
    if (height === undefined) openGlide(at);
    else {
      openGlide(at, Number(height), Number(arrivalMs));
      flyTo(at, AT_GLIDE);
    }
  },
  /** The forecast at the goal itself, also with a launch close to it. */
  'glide-goal'() {
    const { goal } = S.glide;
    if (goal) requestPlace(latLon(goal));
  },
  'glide-tune'() {
    update(S.glide, { tuned: !S.glide.tuned });
  },
  'glide-wind'() {
    update(S.glide, { still: !S.glide.still });
    /* the switch speaks its own state */
    announce('verdict');
  },
  /** Puts the wing at a distance from the start, m. */
  'glide-at': metres => moveWing(Number(metres)),
  /** Puts the wing back to the start. */
  'glide-rest'() {
    update(S.glide, { along: null });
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
  update(S.glide, { along: null });
  return true;
}
