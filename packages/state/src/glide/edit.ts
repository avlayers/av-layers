/** Choosing a glide and moving its ends. */
import { valueOf } from '@av/feed';
import { GLIDE_HEIGHTS_M, isReached, type GlideMap, type Pos, type Spot } from '@av/pilot';
import { completeAt, isSamePlace, launchAt } from '../placeat.ts';
import { assign, NEW_GLIDE, openPlace, S } from '../state.ts';
import { openPane } from '../navigation.ts';
import { reachNow, setDragged } from './search.ts';

function heightAt(spot: Spot | null): number {
  if (!spot) return GLIDE_HEIGHTS_M.pin;
  return spot.flat ? GLIDE_HEIGHTS_M.winch : GLIDE_HEIGHTS_M.slope;
}
function spotAt(at: Pos): Spot | null {
  const site = openPlace(S);
  return site && isSamePlace(site.at, at) ? site : completeAt(at);
}
/** Open a glide at a place or from the wing on a route (height above ground in m, local time in h). */
export function startGlide(at: Pos, above?: { readonly height: number; readonly t: number }): void {
  /* The settings of a link end with its glide. */
  const last = S.glide.wing ? NEW_GLIDE : S.glide;
  const again = last.from && isSamePlace(last.from.at, at);
  const spot = above ? null : spotAt(at);
  const startHeight = above?.height ?? heightAt(spot ?? valueOf(launchAt(at)));
  const goal = again ? last.goal : null;
  openPane('glide', { t: above?.t });
  S.glide =
    again && !above
      ? { ...last, still: false }
      : { ...last, from: { at, spot }, startHeight, goal, along: null, still: false };
  S.extent = { points: () => edgeOf(reachNow()), pad: 26, max: 2.6 };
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

export function setGlideGoal(at: Pos): void {
  assign(S.glide, { goal: at, along: null });
  /* a reach that is still loading does not move the map any more */
  S.extent = null;
}
/** Hold the forecast along the path while either end is moving. */
export function dragGlide(end: 'start' | 'goal', at: Pos): void {
  if (end === 'start') assign(S.glide, { from: { at, spot: null }, along: null });
  else setGlideGoal(at);
  setDragged(end);
}
export const releaseGlide = (): void => setDragged(null);
