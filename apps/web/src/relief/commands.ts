/** Commands of the 3D view. */
import { render } from '../core/frames.ts';
import { closeRelief } from '../core/navigation.ts';
import { act, define } from '../core/run.ts';
import { isIn3d, S } from '../core/state.ts';
import { isInView } from '../core/view.ts';
import { frameAgain } from '../map/camera.ts';
import { startOverMap } from './aim.ts';
import { followNow, middleNow, reliefView, returnFocus, startOver } from './host.tsx';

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
