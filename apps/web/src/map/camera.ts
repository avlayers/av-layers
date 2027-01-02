/** Animated movements of the camera, one at a time. Touch on the map stops them. */
import { edges, fitView, freeAt, NO_INSETS, toScreen, WHOLE_WORLD, type Insets, type Range, type Size } from '@av/map';
import { WORLD, xNear, type Pos, type View } from '@av/pilot';
import { clamp, easeInOut, mix } from '@av/air/math';
import {
  animate,
  update,
  frame,
  isAnimating,
  isPaneBeside,
  isStill,
  render,
  S,
  shownLayer,
  stopAnimation,
  type Extent
} from '@av/state';
import { durations, heights } from '@av/tokens';
import { safeTop } from '../dom/measure.ts';
import { hasLegend, hidesMap, rests } from '../parts/pane/index.ts';
import { openTool } from './tools.ts';

interface Screen {
  readonly size: Size;
  readonly range: Range;
  redraw(): void;
}
/* A linked route can open after watchSize measures the page but before the map mounts. */
let screen: Screen = {
  get size() {
    return { ...frame, below: 0 };
  },
  range: WHOLE_WORLD,
  redraw() {}
};
export const setScreen = (is: Screen): void => {
  screen = is;
};
/** Whether the map has its section from the app, which shows what was opened. */
let isOwn = false;
export const isOwnSection = (): boolean => isOwn;
/** Where the map was before its places moved out from under a pane that has grown, and what was free of it then. */
let pushed: { readonly free: string; readonly from: View } | null = null;
/** Changes once per camera command or user movement, never during a frame of its animation. */
let movement = 0;
export const cameraVersion = (): number => movement;
/** The pilot moves the map. */
export function handOver(): void {
  movement++;
  stopAnimation('camera');
  isOwn = false;
  pushed = null;
}
export const isFlying = (): boolean => isAnimating('camera');
/** Space for half a mark: to its sides, above its place, and below it with its name, px. */
const MARK = { side: 42, above: 8, below: 36 };
/** Half a turnpoint, px. */
const TURN = 16;
/** The buttons on the right: a column on a phone that is held upright, else a row at the top, px. */
const onRight = (): number => (isPaneBeside() ? 34 : heights.rim + heights.hit);
/** Where the map begins below its first row of buttons, px. */
export const belowButtons = (): number => Math.max(heights.rim, safeTop()) + heights.hit + 8;
/** What lies over the map: the buttons at the top and on the right, the altitude of the wind on the left, the legend and the scale, px. */
const insets = (): Insets => ({
  top: belowButtons(),
  right: onRight(),
  bottom: shownLayer() && hasLegend() ? 92 : 34,
  left: S.map.wind ? 58 : 0
});

const wraps = (): boolean => screen.range.box[2] - screen.range.box[0] >= WORLD;
const nearX = (x: number, near: number): number => (wraps() ? xNear(x, near) : x);

/** The size of the map once the pane has its next one. */
const settled = (): Size => ({ ...screen.size, ...rests() });
/** How far a place is outside of the free part of the map, across and down, px. The free part ends this far from its edges. */
function outside([x, y]: Pos, { top, right, bottom, left }: Insets): Pos {
  const size = settled();
  const [px, py] = toScreen(S.map, size, nearX(x, S.map.x), y);
  const [from, to] = freeAt(size, py - right);
  const [, floor] = edges(size);
  return [px - clamp(px, from + left, to - right), py - clamp(py, top, floor - bottom)];
}
const isFree = (at: Pos, by: Insets): boolean => outside(at, by).every(px => Math.abs(px) < 0.5);
/** The room for a mark between what lies over the map. */
function markRoom(): Insets {
  const { top, right, bottom, left } = insets();
  return {
    top: top + MARK.above,
    right: Math.max(MARK.side, right + TURN),
    bottom: bottom + MARK.below,
    left: left + MARK.side
  };
}
export const inSight = (at: Pos): boolean => isFree(at, markRoom());

function move({ x, y, k }: View, ms: number): void {
  movement++;
  isOwn = true;
  pushed = null;
  const view = S.map;
  const from = { x: nearX(view.x, x), y: view.y, k: view.k };
  /* the 3D view covers the map and has a camera of its own */
  if (isStill() || S.relief) {
    stopAnimation('camera');
    update(view, { x, y, k });
    return;
  }
  /* zoom out a little on a long way */
  const far = (Math.hypot(x - from.x, y - from.y) * Math.min(from.k, k)) / 390;
  const rise = clamp(far - 1.2, 0, 1.6) * 0.5;
  animate(
    'camera',
    ms + 160 * Math.min(2, far),
    u => {
      update(
        view,
        {
          x: mix(from.x, x, u),
          y: mix(from.y, y, u),
          k: from.k * (k / from.k) ** u * Math.exp(-rise * Math.sin(Math.PI * u))
        },
        () => screen.redraw()
      );
    },
    render,
    easeInOut
  );
}
/** Moves a place to the middle of the free part of the map. */
export function flyTo([x, y]: Pos, k = S.map.k): void {
  const { left, right } = rests().behind;
  move({ x: x + (right - left) / 2 / k, y, k }, durations.fly);
}
/** Moves the map to a place that is not open, and the 3D view as well. The list beside it and the time bar go there too. */
export function lookAt(at: Pos, k: number): void {
  update(S, { lastSite: null, ...(S.relief && { reliefTarget: at, fromLaunch: false }) });
  flyTo(at, k);
  isOwn = false;
}
/** Shows all points above the pane at its next height. */
function fitTo(points: readonly Pos[], { pad, max }: Pick<Extent, 'pad' | 'max'>): void {
  if (!points.length) return;
  const to: View = fitView(points, settled(), screen.range, { pad, max, over: insets() });
  const x = nearX(S.map.x, to.x);
  const { y, k } = S.map;
  if (Math.hypot(to.x - x, to.y - y) * to.k < 2 && Math.abs(to.k / k - 1) < 0.01) {
    if (x !== S.map.x) {
      update(S.map, { x: to.x });
    }
    return;
  }
  move(to, durations.fit);
}
/** The places of the open pane that stay in sight when it grows. The layers are picked for the map as it is. */
function kept(): readonly Pos[] {
  const { pane, site, isPicking } = S;
  if (isPicking) return [];
  if (pane === 'launch') return site ? [site.at] : [];
  return openTool()?.keeps?.() ?? [];
}
/** What the last render showed. */
interface Shown {
  /** What the pane covers, and the size of the screen: another one when either changes. */
  readonly free: string;
  readonly extent: Extent | null;
  /** The place of a pane, which its launch and the airspace over it have in common, else the pane. */
  readonly of: string;
  readonly isInSight: boolean;
}
let last: Shown | null = null;
/** The next render shows the subject of the pane again, also if nothing has changed. */
export const showAgain = (): void => {
  last = null;
};
const freeNow = (): string => {
  const { below, beside, behind } = rests();
  return [below, beside, behind.left, behind.right, behind.down, frame.w].map(px => Math.round((px ?? 0) / 2)).join();
};
/** Space around the places that come into sight again, px. */
const PAD = 44;
/** One place comes back by the shortest way, so that the map moves as little as possible. */
function bringBack(places: readonly Pos[]): void {
  if (places.length > 1) {
    fitTo(places, { pad: PAD, max: S.map.k });
    return;
  }
  const { x, y, k } = S.map;
  const [across, down] = outside(places[0]!, markRoom());
  move({ x: x + across / k, y: y + down / k, k }, durations.fit);
}
/** Runs after every render: shows the subject of a pane that has opened, and its places again when the pane covers them. */
export function keepInSight(): void {
  goBack();
  if (hidesMap()) return;
  const { extent, pane } = S;
  const points = extent && extent.points();
  /* they are still loading */
  if (extent && !points) return;
  const places = kept();
  const isInSight = places.length > 0 && places.every(inSight);
  const of = pane === 'launch' || pane === 'zone' ? places.join() : String(pane);
  const next: Shown = { free: freeNow(), extent, of, isInSight };
  const before = last;
  last = next;
  if (points && before?.extent !== extent) {
    fitTo(points, extent!);
    return;
  }
  if (!before || before.free === next.free) return;
  if (before.of !== of) pushed = null;
  if (pushed?.free === next.free) move(pushed.from, durations.fit);
  else if (places.length && !isInSight) makeRoom(next, before, places);
}
/** The pane covers its places: they move out from under it. */
function makeRoom(now: Shown, before: Shown, places: readonly Pos[]): void {
  const { extent } = now;
  const points = extent?.points();
  const { x, y, k } = S.map;
  const back = pushed ?? { free: before.free, from: { x, y, k } };
  if (points) fitTo(points, extent!);
  else if (before.isInSight && before.of === now.of) {
    bringBack(places);
    /* as good as the screen allows, so they come back again with the next one */
    last = { ...now, isInSight: true };
  } else return;
  pushed = back;
}
/** Back to the section of a pane that is open again, or to the one from before all panes. */
function goBack(): void {
  const { returnsTo: to } = S;
  if (!to) return;
  update(S, { returnsTo: null });
  /* the flat map follows the camera of the 3D view */
  if (S.relief) return;
  if (!to.isLeft || !kept().every(at => isFree(at, NO_INSETS))) move(to, durations.fit);
}
