/** The 3D view: sunlit slopes, wind, lift, clouds, airspace and the flight path, from outside or from launch. */
import { render as renderInto } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Rect } from '@av/map';
import { ReliefView } from '@av/map/relief';
import { bearing } from '@av/pilot';
import { drawing, path, placed } from '@av/sky/svg';
import { Loading, Svg } from '@av/ui';
import { showTime } from '../core/clockwork.ts';
import { feed } from '../core/feed.ts';
import { landingOf } from '../core/forecast.ts';
import { onBeat, render } from '../core/frames.ts';
import { isStill } from '../core/motion.ts';
import { act, define, toastError } from '../core/run.ts';
import { frame, isWide, onResize } from '../core/size.ts';
import { assign, isIn3d, S } from '../core/state.ts';
import { dayOf, hourOf, lastHour } from '../core/time.ts';
import { blockedBy } from '../map/blocked.ts';
import { mapStage } from '../map/MapView.tsx';
import { barHeight, covered, onCover } from '../parts/pane/index.ts';
import { startOverMap, subjectNow } from './aim.ts';
import { cloudSheet } from './clouds.ts';
import { Labels } from './labels/Labels.tsx';
import { openView } from './open.ts';
import { sceneNow } from './scene.ts';

/** The picture continues this far under the round corners of the pane, and has this least height, px. */
const UNDER = 14;
const MIN = 120;
/** The view is made on first use. `labels` is the element for the labels. */
let view: ReliefView | null = null;
let labels: HTMLElement | null = null;
/** Turns the compass while it is on the page. */
let turnNeedle: ((degrees: number) => void) | null = null;
const redraw = (): void => view?.redraw();

function sizeNow(): { readonly w: number; readonly h: number } {
  const map = labels?.parentElement;
  if (isWide()) return { w: map?.clientWidth ?? frame.w, h: map?.clientHeight ?? frame.h };
  const [below, beside] = covered();
  return { w: frame.w - beside, h: Math.max(MIN, frame.h - (S.tall ? barHeight() : below) + UNDER) };
}
/** The marks of the map below the 3D view cannot be focused. */
function coverMarks(is: boolean): void {
  const stage = mapStage();
  if (stage) stage.marks.inert = is;
}
const blocked = (): readonly Rect[] => (labels ? blockedBy(labels) : []);
function giveUp(why: string): void {
  S.relief = null;
  S.fromLaunch = false;
  toastError('cube', why);
}
const makeView = (): ReliefView =>
  new ReliefView({
    subject: subjectNow,
    scene(world) {
      return sceneNow(world, {
        yaw: view?.yaw ?? 0,
        isCovered: S.full !== null || S.tall,
        drawLabels(context, { marks, weather, open }) {
          if (!labels) return;
          const flight = view?.flightPosition ?? null;
          const props = { context, marks, open, flight, towers: weather.bolts, blocked: blocked() };
          renderInto(<Labels {...props} />, labels);
        }
      });
    },
    size: sizeNow,
    clouds: cloudSheet,
    isStill,
    flat: () => S.map,
    relief(box, cell) {
      const ground = feed().relief(box, cell);
      if (ground.state === 'ready') return ground.value;
      return ground.state === 'loading' ? 'coming' : 'lost';
    },
    failed: () => giveUp('3D view not loaded'),
    tap: at => act(`tap:${at.join()}`),
    setLive: coverMarks,
    drawn: north => turnNeedle?.(Math.round(north))
  });
function Relief() {
  const box = useRef<HTMLDivElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    view ??= makeView();
    const own = labelsRef.current!;
    labels = own;
    onCover(redraw);
    onResize(redraw);
    if (view.works3d) view.show(box.current!);
    else giveUp('No 3D on this device');
    const stop = onBeat(redraw);
    return () => {
      stop();
      coverMarks(false);
      labels = null;
      renderInto(null, own);
    };
  }, []);
  useEffect(redraw);
  return (
    <div class="relief" ref={box}>
      {/* the sky behind the labels is light in both looks */}
      <div class="map-marks" data-look="light" ref={labelsRef} />
      <Loading label="Loading the 3D view" />
    </div>
  );
}
const NORTH = 'M12 2.5l4.5 9.5h-9z';
const SOUTH = 'M12 21.5L7.5 12h9z';
function Compass() {
  const [north, setNorth] = useState(0);
  useEffect(() => {
    turnNeedle = setNorth;
    return () => {
      turnNeedle = null;
    };
  }, []);
  const needle = placed(
    { x: 12, y: 12, turn: north },
    placed({ x: -12, y: -12 }, path('north', NORTH) + path('south', SOUTH))
  );
  return (
    <button class="fab" data-act="north" aria-label="Turn north up">
      <Svg of={drawing('', { width: 26, height: 26, view: [0, 0, 24, 24] }, needle)} />
    </button>
  );
}
export const reliefParts = { Relief, Compass };

function enter(): void {
  startOverMap();
  S.relief = 'open';
  S.tall = false;
}
/** Tilts back to the map, which keeps the place the camera looked at. */
function leave(): void {
  S.relief = 'closing';
  S.fromLaunch = false;
  view?.leave(middle => {
    const { kind } = openView();
    if (middle && (S.looksAt || (kind !== 'route' && kind !== 'glide'))) [S.map.x, S.map.y] = middle;
    assign(S, { relief: null, looksAt: null });
    render();
  });
}
/** Duration of a flight along a route and along a glide, ms, and distance of the camera behind the wing, km. */
const ROUTE_RIDE = { ms: 26_000, km: 1.7 };
const GLIDE_RIDE = { ms: 11_000, km: 0.95 };
/** Flies along the path. On a route the time moves with it; the start time stays the same. */
function ride(): void {
  const { path: line, hours } = openView();
  if (!view || !line.length) return;
  const { t: start, pane } = S;
  const { ms, km } = hours ? ROUTE_RIDE : GLIDE_RIDE;
  view.followPath(
    line.map(({ at: [x, y], z }) => [x, y, z] as const),
    ms,
    km,
    share => {
      const t = start + hours * share;
      if (S.t !== start || S.pane !== pane) view?.stopFollowing();
      else if (hours && dayOf(t) === dayOf(start) && hourOf(t) <= lastHour()) showTime(t);
    },
    () => showTime(null)
  );
}
define({
  relief() {
    if (isIn3d()) leave();
    else if (!S.relief) enter();
  },
  /** The view from launch, towards the landing. */
  stand() {
    const spot = S.site;
    if (!spot) return;
    S.fromLaunch = !S.fromLaunch;
    if (!S.fromLaunch) return;
    const landing = landingOf(spot);
    view?.face(landing ? bearing(spot.at, landing.at) : (spot.faces ?? 180));
  },
  north: () => view?.north(),
  'relief-zoom': by => view?.zoom(Number(by)),
  /** Turns the view like a finger that moves by `dx,dy` px. */
  'relief-turn'(text) {
    const [dx = 0, dy = 0] = text.split(',').map(Number);
    view?.turn(dx, dy);
  },
  /** A tap on the place in the middle. */
  'relief-tap'() {
    const middle = view?.middle;
    if (middle) act(`tap:${middle.join()}`);
  },
  ride: () => (view?.flightPosition ? view.stopFollowing() : ride()),
  /** For a mark without a command. */
  none() {}
});
