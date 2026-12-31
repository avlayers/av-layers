/** The 3D view of the app: the engine of @av/map with its size, its scene and its labels. The flat map below follows it. */
import { render as renderInto } from 'preact';
import type { Covers } from '@av/map';
import { groundAround, ReliefView, type PictureSize, type Sight, type World } from '@av/map/relief';
import type { Box, Pos, Relief } from '@av/pilot';
import { endDraw, feed } from '../core/feed.ts';
import { render } from '../core/frames.ts';
import { isStill } from '../core/motion.ts';
import { closeRelief, leaveSections } from '../core/navigation.ts';
import { act, toast } from '../core/run.ts';
import { frame, isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { setView } from '../core/view.ts';
import { coversOf } from '../map/covers.ts';
import { updateLaunches } from '../map/launches.ts';
import { mapStage } from '../map/MapView.tsx';
import { tapFor } from '../map/tools.ts';
import { keepFocus } from '../parts/keepFocus.ts';
import { barHeight, covered, isMapHidden } from '../parts/pane/index.ts';
import { subjectNow } from './aim.ts';
import { cloudSheet } from './clouds.ts';
import { areaOf } from './ground.ts';
import { Labels } from './labels/Labels.tsx';
import { isLandDark } from './land.ts';
import { isInFlight, openView } from './open.ts';
import { isViewDark } from '../paint/look.ts';
import { sceneNow } from './scene.ts';

/** The picture continues this far under the round corners of the pane, and has this least height, px. */
const UNDER = 14;
const MIN = 120;
/** The element for the labels, while the view is on the page. */
let labels: HTMLElement | null = null;
export function setLabels(element: HTMLElement | null): void {
  if (labels && !element) renderInto(null, labels);
  labels = element;
}
function sizeNow(): PictureSize {
  const map = labels?.parentElement;
  const { below, beside, behind } = covered();
  if (isWide()) return { w: map?.clientWidth ?? frame.w, h: map?.clientHeight ?? frame.h, behind };
  return { w: frame.w - beside, h: Math.max(MIN, frame.h - (S.tall ? barHeight() : below) + UNDER) };
}
const covers = (): Covers => (labels ? coversOf(labels) : [[], []]);
/** Moves the focus from a mark, which disappears with the view, to the button of the view. */
export function returnFocus(): void {
  if (labels?.contains(document.activeElement))
    document.querySelector<HTMLElement>('[data-act=relief]')?.focus({ preventScroll: true });
}
export function giveUp(why: string): void {
  closeRelief();
  toast('cube', why);
}

/** Turns the compass while it is on the page. */
let turnNeedle: ((degrees: number) => void) | null = null;
export const setNeedle = (turn: typeof turnNeedle): void => {
  turnNeedle = turn;
};

/** The camera rests after this long without a movement, ms. */
const REST_MS = 150;
let middle: Pos = [0, 0];
let resting: ReturnType<typeof setTimeout> | undefined;
/** The place that the camera looks at. Until there is a picture it is the middle of the flat map. */
export const middleNow = (): Pos => middle;
export function startOver(at: Pos): void {
  middle = at;
}
function rest(): void {
  clearTimeout(resting);
  resting = undefined;
}
/** How far the middle of the map is from the middle of its free part, in units of the map. */
function aside(): number {
  const { left, right } = covered().behind;
  return (right - left) / 2 / S.map.k;
}
/** Moves the flat map to the place that the camera looks at. */
export function followNow(): void {
  rest();
  [S.map.x, S.map.y] = [middle[0] + aside(), middle[1]];
}
function follow(at: Pos): void {
  if (Math.hypot(at[0] - middle[0], at[1] - middle[1]) < 0.01) return;
  middle = at;
  clearTimeout(resting);
  resting = setTimeout(() => {
    if (S.relief !== 'open') return;
    followNow();
    render();
  }, REST_MS);
}
/** The flat map is the view of the app again. */
function uncover(): void {
  rest();
  setView('relief', null);
  mapStage()?.setCovered(false);
}
/** Of the last frame; null before the first one. */
let sight: Sight | null = null;
/** The land is in the dark below this height of the sun, degrees. */
const DUSK = 2;
let isDusk = false;
function setSun(height: number): void {
  if (height < DUSK === isDusk) return;
  isDusk = height < DUSK;
  render();
}
function shows(now: Sight | null): void {
  sight = now;
  if (!now) {
    uncover();
    return;
  }
  mapStage()?.setCovered(true);
  turnNeedle?.(Math.round(now.north));
  follow(now.middle);
}
/** The view of the app is the whole ground, also before the first frame, so everything on it is loaded at once. */
function takeView(world: World): void {
  const area = areaOf(world, 'wide');
  setView('relief', {
    ...area,
    whole: area.box,
    get scale() {
      return sight?.scale ?? S.map.k;
    },
    get north() {
      return sight?.north ?? 0;
    },
    get isMoving() {
      return resting !== undefined;
    },
    get isDark() {
      return isDusk || isLandDark();
    },
    get isSurfaceDark() {
      return isLandDark();
    },
    has: at => sight?.has(at) ?? true
  });
  updateLaunches(at => world.ground(...at) !== null);
}

function readHeights(box: Box, cell: number): Relief | 'coming' | 'lost' {
  const ground = feed().relief(box, cell);
  if (ground.state === 'ready') return ground.value;
  return ground.state === 'loading' ? 'coming' : 'lost';
}
/** Asks for the ground at once, because the start of the engine takes a while on a slow phone. */
export function loadGround(): void {
  groundAround(subjectNow().at, readHeights);
}
let view: ReliefView | null = null;
const makeView = (): ReliefView =>
  new ReliefView({
    subject: subjectNow,
    scene(world) {
      if (S.relief === 'open') takeView(world);
      const scene = sceneNow(world, {
        isCovered: S.full !== null || isMapHidden(),
        redraw,
        drawLabels(context, { marks, weather, open }) {
          const element = labels;
          if (element) {
            const props = { context, marks, open, weather, covers: covers() };
            element.dataset['look'] = isViewDark() ? 'dark' : 'light';
            keepFocus(() => renderInto(<Labels {...props} />, element));
          }
        }
      });
      setSun(scene.conditions.sun.height);
      return scene;
    },
    size: sizeNow,
    clouds: cloudSheet,
    isStill,
    flat: () => ({ x: S.map.x - aside(), y: S.map.y, k: S.map.k }),
    relief: readHeights,
    failed: () => giveUp('3D view not loaded'),
    tap: at => act(tapFor(`tap:${at.join()}`)),
    moved: leaveSections,
    stopsFlight() {
      if (!isInFlight(openView())) return false;
      act('play');
      return true;
    },
    shows,
    afterDraw() {
      if (S.relief === 'open') endDraw();
    }
  });
/** The view is made on first use. */
export function openedView(): ReliefView {
  view ??= makeView();
  return view;
}
/** Null before the first use. */
export const reliefView = (): ReliefView | null => view;
export const redraw = (): void => view?.redraw();
