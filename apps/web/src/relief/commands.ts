/** Commands of the 3D view. */
import type { View } from '@av/pilot';
import { render } from '../core/frames.ts';
import { closeRelief, putOverPanes } from '../core/navigation.ts';
import { act, define } from '../core/run.ts';
import { assign, isIn3d, S } from '../core/state.ts';
import { showAgain } from '../map/camera.ts';
import { startOverMap } from './aim.ts';
import { followNow, loadGround, middleNow, reliefView, returnFocus, startOver } from './host.tsx';

/** The section of the flat map before the 3D view. */
let section: View | null = null;
function enter(): void {
  const { x, y, k } = S.map;
  section = { x, y, k };
  startOverMap();
  startOver([S.map.x, S.map.y]);
  S.relief = 'open';
  putOverPanes();
  S.tall = false;
  loadGround();
}
function close(): void {
  closeRelief();
  render();
}
/** Tilts back to the map: to its own section, or if the camera has moved on to the place that it looks at. */
function leave(): void {
  const view = reliefView();
  S.fromLaunch = false;
  returnFocus();
  if (view?.isAtStart && section) assign(S.map, section);
  else {
    followNow();
    showAgain();
  }
  /* its code is still loading */
  if (!view) {
    close();
    return;
  }
  S.relief = 'closing';
  view.leave(close);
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
  /** The view from launch, down the slope. */
  stand() {
    const spot = S.site;
    if (!spot) return;
    S.fromLaunch = !S.fromLaunch;
    if (S.fromLaunch) reliefView()?.face(spot.faces ?? 180);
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
  'relief-tap': () => act(`tap:${middleNow().join()}`)
});
