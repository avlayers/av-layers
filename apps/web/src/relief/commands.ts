/** Commands of the V2 3D view (`@av/route3d`). */
import type { View } from '@av/pilot';
import {
  act,
  update,
  cancelRouteDrag,
  closeRelief,
  define,
  isIn3d,
  placeText,
  putOverPanes,
  render,
  S,
  stopPlay
} from '@av/state';
import type { Route3DBasemap, Route3DCameraMode, Route3DQuality } from '@av/route3d/contract';
import { openView } from './open.ts';
import { showAgain } from '../map/camera.ts';
import { followNow, hasMoved, middleNow, returnFocus, route3dController, startOver } from './bridge.ts';
import {
  cycleReliefSpeed,
  pickReliefAnchor,
  pickReliefMode,
  setReliefBasemap,
  setReliefQuality,
  toggleReliefLift,
  toggleReliefMenu,
  toggleReliefPlay
} from './route3d-host.ts';

/** The section of the flat map before entering the 3D view. */
let section: View | null = null;

function enter(): void {
  cancelRouteDrag();
  const { x, y, k } = S.map;
  section = { x, y, k };
  startOver([S.map.x, S.map.y]);
  if (openView().kind !== 'route') stopPlay();
  update(S, { relief: 'open' });
  putOverPanes();
  update(S, { tall: false });
}

function leave(): void {
  update(S, { fromLaunch: false });
  returnFocus();
  if (!hasMoved() && section) update(S.map, section);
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
    update(S, { fromLaunch: !S.fromLaunch });
    route3dController()?.setState({ cameraMode: S.fromLaunch ? 'stand' : 'overview' });
  },
  north: () => {
    route3dController()?.resetNorth();
  },
  /** Moves the camera back to the subject overview. */
  'relief-aim': () => {
    update(S, { fromLaunch: false });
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
  'relief-tap': () => act(`tap:${placeText(middleNow())}`),
  'relief-play': toggleReliefPlay,
  'relief-speed': cycleReliefSpeed,
  'relief-mode': mode => pickReliefMode(mode as Route3DCameraMode),
  'relief-anchor': pickReliefAnchor,
  'relief-menu': toggleReliefMenu,
  'relief-lift': toggleReliefLift,
  'relief-basemap': next => setReliefBasemap(next as Route3DBasemap),
  'relief-quality': next => setReliefQuality(next as Route3DQuality)
});
