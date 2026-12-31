/** Commands of the V2 3D view (`@av/route3d`). */
import type { View } from '@av/map';
import { render } from '../core/frames.ts';
import { closeRelief, putOverPanes } from '../core/navigation.ts';
import { act, define } from '../core/run.ts';
import { assign, isIn3d, S } from '../core/state.ts';
import { showAgain } from '../map/camera.ts';
import { followNow, hasMoved, middleNow, returnFocus, route3dController, startOver } from './bridge.ts';

/** The section of the flat map before entering the 3D view. */
let section: View | null = null;

function enter(): void {
  const { x, y, k } = S.map;
  section = { x, y, k };
  startOver([S.map.x, S.map.y]);
  S.relief = 'open';
  putOverPanes();
  S.tall = false;
}

function leave(): void {
  S.fromLaunch = false;
  returnFocus();
  if (!hasMoved() && section) assign(S.map, section);
  else {
    followNow();
    showAgain();
  }
  closeRelief();
  render();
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
  /** Toggle the ground-level stand perspective looking down the slope / course. */
  stand() {
    const spot = S.site;
    if (!spot) return;
    S.fromLaunch = !S.fromLaunch;
    route3dController()?.setState({ cameraMode: S.fromLaunch ? 'stand' : 'overview' });
  },
  north: () => {
    route3dController()?.resetNorth();
  },
  /** Moves the camera back to the subject overview. */
  'relief-aim': () => {
    S.fromLaunch = false;
    route3dController()?.jumpTo({ mode: 'overview' });
  },
  'relief-zoom': by => {
    route3dController()?.zoomBy(Number(by));
  },
  /** One step with the keyboard, `dx,dy` px. */
  'relief-step'(text) {
    const [dx, dy] = partsOf(text);
    route3dController()?.stepCamera(dx, dy);
  },
  /** A tap on the place in the middle. */
  'relief-tap': () => act(`tap:${middleNow().join()}`)
});
