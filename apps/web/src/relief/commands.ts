/** Commands of the 3D view. */
import type { Vec3 } from '@av/map/relief';
import { bearing } from '@av/pilot';
import { mix } from '@av/sky/math';
import { showTime } from '../core/clockwork.ts';
import { landingOf } from '../core/forecast.ts';
import { render } from '../core/frames.ts';
import { closeRelief } from '../core/navigation.ts';
import { act, define } from '../core/run.ts';
import { isIn3d, S } from '../core/state.ts';
import { dayOf, hourOf, lastHour } from '../core/time.ts';
import { isInView } from '../core/view.ts';
import { frameAgain } from '../map/camera.ts';
import { startOverMap } from './aim.ts';
import { followNow, middleNow, reliefView, returnFocus, startOver } from './host.tsx';
import { openView, type FlightPoint } from './open.ts';

function enter(): void {
  const { site } = S;
  startOverMap();
  startOver([S.map.x, S.map.y]);
  /* the wide layout has an open launch, which the map can have left */
  if (site && !S.pane && !isInView(site.at)) S.looksAt = [S.map.x, S.map.y];
  S.relief = 'open';
  S.tall = false;
}
function close(): void {
  closeRelief();
  render();
}
/** Tilts back to the map, which keeps the place that the camera looked at, or shows the whole line again. */
function leave(): void {
  const view = reliefView();
  S.fromLaunch = false;
  returnFocus();
  followNow();
  frameAgain();
  /* its code is still loading */
  if (!view) {
    close();
    return;
  }
  S.relief = 'closing';
  view.leave(close);
}

/** Duration of a flight along a route and along a glide, ms, and distance of the camera behind the wing, km. */
const RIDES = { route: { ms: 26_000, km: 1.7 }, glide: { ms: 11_000, km: 0.95 } } as const;
/** The time at a place in the list of points. */
function timeAt(path: readonly FlightPoint[], point: number): number {
  const i = Math.min(path.length - 2, Math.floor(point));
  return mix(path[i]!.t, path[i + 1]!.t, point - i);
}
/** Flies along the path. On a route the time moves with it; the start time stays the same. */
function ride(): void {
  const { path, kind } = openView();
  const view = reliefView();
  if (!view || path.length < 2 || (kind !== 'route' && kind !== 'glide')) return;
  const { t: start, pane } = S;
  const { ms, km } = RIDES[kind];
  const line = path.map(({ at: [x, y], z }): Vec3 => [x, y, z]);
  const step = (point: number): void => {
    const t = timeAt(path, point);
    if (S.t !== start || S.pane !== pane) view.stopFollowing();
    else if (t !== start && dayOf(t) === dayOf(start) && hourOf(t) <= lastHour()) showTime(t);
  };
  view.followPath(line, ms, km, step, () => showTime(null));
}
/** `dx,dy`, px. */
const partsOf = (text: string): readonly [number, number] => {
  const [dx = 0, dy = 0] = text.split(',').map(Number);
  return [dx, dy];
};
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
    reliefView()?.face(landing ? bearing(spot.at, landing.at) : (spot.faces ?? 180));
  },
  north: () => reliefView()?.north(),
  /** Moves the camera to the subject again. */
  'relief-aim': () => reliefView()?.aim(),
  'relief-zoom': by => reliefView()?.zoom(Number(by)),
  /** One step with the keyboard, `dx,dy` px: turns to the side and moves ahead, or looks around from launch. */
  'relief-step'(text) {
    const [dx, dy] = partsOf(text);
    reliefView()?.turn(dx, S.fromLaunch ? dy : 0);
    if (!S.fromLaunch) reliefView()?.pan(0, dy);
  },
  /** A tap on the place in the middle. */
  'relief-tap': () => act(`tap:${middleNow().join()}`),
  ride() {
    const view = reliefView();
    if (view?.flightPosition) view.stopFollowing();
    else ride();
  }
});
