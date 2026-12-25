/** Opening a glide and leaving it, and what it stands on. */
import { isBare, type GlideMap, type Pos, type Spot } from '@av/pilot';
import { leastBy } from '@av/sky/math';
import { toMap } from '../core/cover.ts';
import { act, define, render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { launchesInView } from '../map/launches.ts';
import { glideGoal, reachNow } from './model.ts';
import { glideStart } from './start.ts';

/** From the bare map a glide starts at a launch this close to its middle, px. */
const NEAR = 150;
/** Metres above the ground: off a slope, off a winch, and over any other place. */
const OFF_SLOPE = 10;
const OFF_WINCH = 400;
const OVER_GROUND = 300;
function launchInMiddle(): Spot | null {
  const { x, y, k } = S.map;
  const away = ({ at }: Spot): number => Math.hypot(at[0] - x, at[1] - y) * k;
  const launches = launchesInView()
    .map(({ spot }) => spot)
    .filter(spot => !isBare(spot));
  const nearest = leastBy(launches, away);
  return nearest && away(nearest) < NEAR ? nearest : null;
}
function heightAt(spot: Spot | null): number {
  if (!spot) return OVER_GROUND;
  return spot.flat ? OFF_WINCH : OFF_SLOPE;
}
function open(): void {
  const { pane, site, map } = S;
  const isLaunch = pane === 'launch' && site !== null;
  const spot = isLaunch ? site : launchInMiddle();
  if (spot) S.site = spot;
  S.glide = {
    ...S.glide,
    from: spot ? { kind: 'site' } : { kind: 'spot', at: [map.x, map.y] },
    goal: null,
    extra: heightAt(spot),
    back: isLaunch || pane === 'route' ? pane : null
  };
  S.pane = 'glide';
  S.page = null;
  S.week = false;
  S.tall = false;
  S.map.layer = 'call';
  toMap();
  frameReach();
}

/** Every so many cells of the reach is enough to know how far it goes. */
const EVERY = 7;
const LOOK_AGAIN_MS = 300;
function edgeOf({ at, side, cell, reach: { height, ground } }: GlideMap): readonly Pos[] {
  const { n } = ground;
  const seen: Pos[] = [];
  for (let k = 0; k < height.length; k += EVERY)
    if (height[k]! > 0) seen.push([at[0] + ((k % n) - side) * cell, at[1] + (Math.floor(k / n) - side) * cell]);
  return seen;
}
/** The whole reach in view, once it is known. */
function frameReach(): void {
  const map = reachNow();
  if (map) {
    const points = edgeOf(map);
    if (points.length) S.frame = { points, pad: 26, most: 2.6 };
    return;
  }
  setTimeout(() => {
    if (S.pane !== 'glide' || S.frame || !reachNow()) return;
    frameReach();
    render();
  }, LOOK_AGAIN_MS);
}

/** A route without a goal goes this far north, units. */
const NORTH = 40;
define({
  glide: open,
  'glide-back'() {
    const { back } = S.glide;
    if (!back) {
      act('close');
      return;
    }
    S.pane = back;
    S.frame = null;
  },
  'glide-wind'() {
    S.glide.still = !S.glide.still;
  },
  'glide-goal'() {
    S.glide.goal = null;
  },
  'glide-to'(text) {
    const [x = NaN, y = NaN] = text.split(',').map(Number);
    if (Number.isFinite(x) && Number.isFinite(y)) S.glide.goal = [x, y];
  },
  'glide-route'() {
    const start = glideStart();
    if (!start) return;
    const goal: Pos = glideGoal() ?? [start.at[0], start.at[1] - NORTH];
    act(`route-set:${start.at.join()};${goal.join()}`);
  }
});
