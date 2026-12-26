/** Commands of the glide pane. */
import { isBare, isReached, type GlideMap, type Pos, type Spot } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { openPane, type Opening } from '../core/navigation.ts';
import { act, define, positionIn } from '../core/run.ts';
import { NEW_GLIDE, S, type State } from '../core/state.ts';
import { viewScale } from '../core/view.ts';
import { launchesInView } from '../map/launches.ts';
import { glideGoal, reachNow } from './search.ts';
import { glideStart } from './start.ts';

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
function openGlide(from: State['glide']['from'], startHeight: number, opening: Opening): void {
  /* the settings of a link end with its glide */
  const last = S.glide.wing ? NEW_GLIDE : S.glide;
  S.glide = { ...last, from, startHeight, goal: null, still: false };
  openPane('glide', opening);
  S.frame = { points: () => edgeOf(reachNow()), pad: 26, max: 2.6 };
}
function open(): void {
  const { pane, site, map } = S;
  const isLaunch = pane === 'launch' && site !== null;
  const spot = isLaunch ? site : launchInMiddle();
  if (spot) S.site = spot;
  const from = spot ? ({ kind: 'site' } as const) : ({ kind: 'spot', at: [map.x, map.y] } as const);
  openGlide(from, heightAt(spot), { over: isLaunch || pane === 'route' });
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
    if (!at) return;
    openGlide({ kind: 'spot', at }, Number(height), { over: true, t: Number(t) });
    S.site = null;
  },
  'glide-wind'() {
    S.glide.still = !S.glide.still;
  },
  'glide-goal'() {
    S.glide.goal = null;
  },
  'glide-to'(text) {
    const at = positionIn(text);
    if (at) S.glide.goal = at;
  },
  'glide-route'() {
    const start = glideStart();
    if (!start) return;
    const goal: Pos = glideGoal() ?? [start.at[0], start.at[1] - NORTH];
    act(`route-set:${start.at.join()};${goal.join()}`);
  }
});
