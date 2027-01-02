/** Lightweight bridge between V2's app shell and `@av/route3d` (no legacy 3D engine imports). */
import type { Pos } from '@av/pilot';
import type { Route3DController } from '@av/route3d/contract';
import { update, closeRelief, frame, isWide, leaveSections, S, setView, toast } from '@av/state';
import { heights, spaces } from '@av/tokens';
import { mapStage } from '../map/stage.ts';
import { isDarkMap } from '../paint/look.ts';
import { covered, type Cover } from '../parts/pane/index.ts';

/** Height of the folded console and its margin, px. */
const CONSOLE_PX = 64;
/** Free space beside the route, px. */
const SIDE = spaces['2xl'];
/** The buttons at the top of the map, and space below them, px. */
const TOP = heights.rim + heights.hit + spaces.xl;
export function compute3DPadding(cov: Cover) {
  return {
    top: TOP,
    right: (isWide() ? cov.behind.right : cov.beside) + SIDE,
    bottom: (isWide() ? 0 : cov.below) + CONSOLE_PX,
    left: (isWide() ? cov.behind.left : 0) + SIDE
  };
}

export function free3DGeometry(layout: Cover) {
  const freeLeft = isWide() ? layout.behind.left : 0;
  const freeRight = isWide() ? layout.behind.right : layout.beside;
  const freeW = Math.max(260, frame.w - freeLeft - freeRight);
  /* 14 px is also the console's own default (route3d console.css) */
  const bottomPx = isWide() ? 14 : layout.below + heights.rim;
  return { cx: Math.round(freeLeft + freeW / 2), w: Math.round(freeW), bottom: Math.round(bottomPx) };
}

/** Registers the active 3D view as covering the flat map and returns a cleanup callback. */
export function coverFlatMap(northRef: { readonly current: number }): () => void {
  const stage = mapStage();
  stage?.setCovered(true);
  const fallbackBox = (): readonly [number, number, number, number] => [
    S.map.x - 200,
    S.map.y - 300,
    S.map.x + 200,
    S.map.y + 300
  ];
  setView('relief', {
    get box() {
      return stage?.bounds(0) ?? fallbackBox();
    },
    get whole() {
      return stage?.bounds(0) ?? fallbackBox();
    },
    step: 0,
    get scale() {
      return S.map.k;
    },
    get north() {
      return northRef.current;
    },
    isMoving: false,
    get isDark() {
      return isDarkMap();
    },
    get isSurfaceDark() {
      return isDarkMap();
    },
    has: () => true
  });
  return () => {
    setView('relief', null);
    mapStage()?.setCovered(false);
  };
}

let activeController: Route3DController | null = null;
export const route3dController = (): Route3DController | null => activeController;
export const setRoute3DController = (ctrl: Route3DController | null): void => {
  activeController = ctrl;
};

let turnNeedle: ((degrees: number) => void) | null = null;
export const setNeedle = (turn: typeof turnNeedle): void => {
  turnNeedle = turn;
};
export const turnCompass = (degrees: number): void => {
  turnNeedle?.(Math.round(degrees));
};

let startAt: Pos = [0, 0];
let middle: Pos = [0, 0];
let moved = false;
export const middleNow = (): Pos => middle;
export const hasMoved = (): boolean => moved;
export function startOver(at: Pos): void {
  startAt = at;
  middle = at;
  moved = false;
}
export function noteMiddle(at: Pos): void {
  middle = at;
  if (!moved && Math.hypot(at[0] - startAt[0], at[1] - startAt[1]) > 0.05) {
    moved = true;
    leaveSections();
  }
}

function aside(): number {
  const { left, right } = covered().behind;
  return (right - left) / 2 / S.map.k;
}

/** Moves the flat map to the place that the 3D camera looks at. */
export function followNow(): void {
  update(S.map, { x: middle[0] + aside(), y: middle[1] });
}

/** Moves keyboard focus from an active 3D pin back to the 3D toggle button when closing. */
export function returnFocus(): void {
  const stage = document.querySelector<HTMLElement>('.route3d-stage');
  if (stage?.contains(document.activeElement)) {
    document.querySelector<HTMLElement>('[data-act=relief]')?.focus({ preventScroll: true });
  }
}

export function giveUp(why: string): void {
  closeRelief();
  toast('cube', why);
}
