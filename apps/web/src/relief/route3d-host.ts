/** Imperative mount, session state, host-event bindings, and command handlers for V2's `@av/route3d` stage. */
import { xy } from '@av/pilot';
import {
  dataKey,
  nextSpeed,
  type Route3DBasemap,
  type Route3DCameraMode,
  type Route3DController,
  type Route3DData,
  type Route3DGround,
  defaultQuality,
  type Route3DQuality,
  type Route3DTelemetry
} from '@av/route3d/contract';
import { dismissMenuOn, type Route3DMenu } from '@av/route3d/console';
import { update, act, beat, isStill, onBeat, placeText, render, S, stopPlay } from '@av/state';
import { onResize } from '../dom/measure.ts';
import { opening, tapFor } from '../map/tools.ts';
import { covered, onCover, type Cover } from '../parts/pane/index.ts';
import { metresNow } from '../route/flight.ts';
import { moveWing } from '../route/wing.ts';
import { compute3DPadding, coverFlatMap, giveUp, noteMiddle, setRoute3DController, turnCompass } from './bridge.ts';
import { setReliefMenuCloser } from './menu.ts';
import { openView } from './open.ts';
import { buildV2Route3DData } from './route3d-adapter.ts';
import { buildV2Point3DData, clearReachOverlayCache } from './route3d-point-adapter.ts';

interface ReliefSessionState {
  ready: boolean;
  groundStatus: Route3DGround;
  playing: boolean;
  speedX: number;
  cameraMode: Route3DCameraMode;
  quality: Route3DQuality;
  activeAnchor: string;
  telemetry: Route3DTelemetry | null;
  basemap: Route3DBasemap | null;
  showLift: boolean;
  menu: Route3DMenu;
  /** The playhead of the day, m. */
  selectedMetres: number;
  isPoint: boolean;
  data: Route3DData | null;
  layout: Cover;
}

interface BuiltActive {
  readonly isPoint: boolean;
  readonly data: Route3DData | null;
  readonly hours: readonly { readonly t: number; readonly metres: number }[];
  readonly selectedMetres: number;
}

function initialCameraMode(isPoint: boolean): Route3DCameraMode {
  if (!isPoint && S.play) return 'chase';
  return S.fromLaunch ? 'stand' : 'overview';
}

function buildActiveData(basemap: Route3DBasemap | null, showLift: boolean): BuiltActive {
  const open = openView();
  const route = open.kind === 'route' ? buildV2Route3DData(basemap, showLift) : null;
  if (route) return { isPoint: false, data: route, hours: [], selectedMetres: metresNow() ?? 0 };
  const pt = buildV2Point3DData(open, basemap, R3D.groundStatus !== 'loading');
  return { isPoint: true, data: pt.data, hours: pt.hours, selectedMetres: pt.selectedMetres };
}

const R3D: ReliefSessionState = {
  ready: false,
  groundStatus: 'loading',
  playing: false,
  speedX: 32,
  cameraMode: 'overview',
  quality: 'medium',
  activeAnchor: 'overview',
  telemetry: null,
  basemap: null,
  showLift: true,
  menu: null,
  selectedMetres: 0,
  isPoint: false,
  data: null,
  layout: covered()
};

/** Only the console follows the moving wing between full app draws. */
export const currentTelemetry = (): Route3DTelemetry | null => R3D.telemetry;

let ctrl: Route3DController | null = null;
let lastFrom3dM = -1;
/** The point viewer owns the clock only while playing the last accepted hour. */
let pointTime: number | null = null;
let lastDataSig = '';
let prevIsPoint: boolean | null = null;
let hours: readonly { readonly t: number; readonly metres: number }[] = [];
const northRef = { current: 0 };

const pointClockInterrupted = () => S.t !== pointTime || (R3D.playing && S.full === 'share');
function syncMetresToHost(metres: number): void {
  if (R3D.isPoint && (!R3D.playing || pointClockInterrupted())) return;
  lastFrom3dM = metres;
  if (!R3D.isPoint) {
    moveWing(metres);
    return;
  }
  if (hours.length === 0) return;
  const near = hours.reduce(
    (best, h) => (Math.abs(h.metres - metres) < Math.abs(best.metres - metres) ? h : best),
    hours[0]!
  );
  if (S.t !== near.t) {
    pointTime = near.t;
    update(S, { t: near.t });
  }
}

function handleCameraChange(snap: {
  readonly mode: Route3DCameraMode;
  readonly northDeg: number;
  readonly middleLat: number;
  readonly middleLon: number;
}): void {
  northRef.current = snap.northDeg;
  const modeChanged = R3D.cameraMode !== snap.mode;
  R3D.cameraMode = snap.mode;
  turnCompass(snap.northDeg);
  noteMiddle(xy(snap.middleLat, snap.middleLon));
  const isStand = snap.mode === 'stand';
  if (S.fromLaunch !== isStand || modeChanged) {
    update(S, { fromLaunch: isStand });
  }
}

function bindHostEvents(): () => void {
  const stopResize = onResize(() => {
    const cov = covered();
    R3D.layout = cov;
    ctrl?.resize();
    ctrl?.setState({ padding: compute3DPadding(cov) });
    render();
  });
  const stopCover = onCover(next => {
    R3D.layout = next;
    ctrl?.setState({ padding: compute3DPadding(next) });
    render();
  });
  const stopBeat = onBeat(() => {
    if (R3D.isPoint) return;
    const m = metresNow();
    if (m === null || Math.abs(m - lastFrom3dM) <= 25) return;
    lastFrom3dM = m;
    const snapFollow = R3D.cameraMode === 'overview' || R3D.cameraMode === 'free';
    if (!S.play) R3D.playing = false;
    if (snapFollow) R3D.cameraMode = 'chase';
    ctrl?.setState({
      metres: m,
      ...(!S.play ? { playing: false } : {}),
      ...(snapFollow ? { cameraMode: 'chase' } : {})
    });
    render();
  });
  return () => {
    stopResize();
    stopCover();
    stopBeat();
  };
}

/** A manual selection can keep the same playhead distance on another day. */
function syncPointClock(active: BuiltActive): void {
  if (active.isPoint && pointTime !== null && pointClockInterrupted()) {
    R3D.playing = false;
    lastFrom3dM = active.selectedMetres;
    ctrl?.setState({ playing: false, metres: active.selectedMetres });
  }
  pointTime = active.isPoint ? S.t : null;
}

/** Read the forecast with the rest of the app. Apply it only after the view commits. */
export function prepareRoute3DView() {
  return { ...R3D, ...buildActiveData(R3D.basemap, R3D.showLift) };
}

export function syncRoute3DView(active: BuiltActive): void {
  R3D.isPoint = active.isPoint;
  R3D.data = active.data;
  R3D.selectedMetres = active.selectedMetres;
  hours = active.hours;
  const switched = prevIsPoint !== null && prevIsPoint !== active.isPoint;
  if (switched) {
    if (active.isPoint) stopPlay();
    R3D.playing = false;
    R3D.activeAnchor = 'overview';
    R3D.cameraMode = 'overview';
    R3D.menu = null;
  }
  prevIsPoint = active.isPoint;
  const sig = active.data ? dataKey(active.data) : '';
  if (active.data && ctrl && sig !== lastDataSig) {
    lastDataSig = sig;
    ctrl.updateData(active.data);
  }
  syncPointClock(active);
  if (switched) ctrl?.setState({ playing: false, cameraMode: 'overview', metres: active.selectedMetres });
  if (!R3D.playing && Math.abs(active.selectedMetres - lastFrom3dM) > 25) {
    lastFrom3dM = active.selectedMetres;
    // A camera left at a stop goes with the wing to a place picked on the line.
    if (!active.isPoint && metresNow() !== null && R3D.cameraMode === 'free') R3D.cameraMode = 'chase';
    ctrl?.setState({ metres: active.selectedMetres, cameraMode: R3D.cameraMode });
  }
  if (!active.isPoint && S.play !== R3D.playing) {
    R3D.playing = S.play;
    ctrl?.setState({ playing: S.play });
  }
  if (switched) render();
}

function initMountedViewer(next: Route3DController): void {
  ctrl = next;
  setRoute3DController(next);
  if (R3D.data) {
    lastDataSig = dataKey(R3D.data);
    next.updateData(R3D.data);
  }
  const mode = initialCameraMode(R3D.isPoint);
  R3D.cameraMode = mode;
  R3D.playing = !R3D.isPoint && S.play;
  next.setState({
    metres: R3D.selectedMetres,
    playing: R3D.playing,
    speedX: R3D.speedX,
    cameraMode: mode,
    quality: R3D.quality,
    reducedMotion: isStill(),
    padding: compute3DPadding(covered())
  });
  render();
}

function resetSession(): void {
  Object.assign(R3D, {
    ready: false,
    groundStatus: 'loading',
    playing: openView().kind === 'route' && S.play,
    speedX: 32,
    cameraMode: 'overview' as Route3DCameraMode,
    quality: defaultQuality(),
    activeAnchor: 'overview',
    telemetry: null,
    basemap: null,
    showLift: true,
    menu: null,
    layout: covered()
  });
  lastFrom3dM = -1;
  pointTime = null;
  lastDataSig = '';
  prevIsPoint = null;
  northRef.current = 0;
}

/** Mounts `@av/route3d` into `host`, covers the flat map, and returns its teardown function. */
export function mountRoute3DHost(host: HTMLDivElement): () => void {
  let alive = true;
  resetSession();
  setReliefMenuCloser(closeMenu);
  const stopDismiss = dismissMenuOn(host, () => R3D.menu !== null, closeMenu);
  const uncover = coverFlatMap(northRef);
  const stopEvents = bindHostEvents();

  void import('@av/route3d')
    .then(({ createRoute3DViewer }) => {
      if (!alive) return;
      const next = createRoute3DViewer(host, {
        onMetresChange: syncMetresToHost,
        onTelemetry(t) {
          R3D.telemetry = t;
          beat('page');
        },
        onPlayingChange(nextPlay) {
          R3D.playing = nextPlay;
          if (!R3D.isPoint) {
            if (nextPlay) update(S, { play: true });
            else stopPlay();
          }
          render();
        },
        onCameraChange: handleCameraChange,
        onAnchorClick(id) {
          R3D.activeAnchor = id;
          render();
        },
        onLandmarkClick({ kind, id, lat, lon }) {
          if (kind === 'launch') act(tapFor(opening(xy(lat, lon), `pin:${id.slice('launch-'.length)}`)));
        },
        onTerrainTap: (lat, lon) => act(tapFor(`tap:${placeText(xy(lat, lon))}`)),
        onError: () => giveUp('3D unavailable'),
        onDrawn() {
          R3D.ready = true;
          render();
        },
        onGround(groundStatus) {
          R3D.groundStatus = groundStatus;
          render();
        }
      });
      if (next.works3d) initMountedViewer(next);
    })
    .catch(() => {
      if (alive) giveUp('3D unavailable');
    });

  return () => {
    alive = false;
    stopEvents();
    uncover();
    setReliefMenuCloser(null);
    stopDismiss();
    setRoute3DController(null);
    clearReachOverlayCache();
    ctrl?.dispose();
    ctrl = null;
    if (R3D.playing && !R3D.isPoint && S.play) {
      stopPlay();
      render();
    }
    R3D.ready = false;
    R3D.playing = false;
    R3D.menu = null;
    R3D.basemap = null;
    R3D.showLift = true;
    R3D.telemetry = null;
  };
}

/** Closes an open console popover; true when one was open. */
function closeMenu(): boolean {
  if (!R3D.menu) return false;
  R3D.menu = null;
  render();
  return true;
}

export function toggleReliefPlay(): void {
  const next = !R3D.playing;
  R3D.playing = next;
  if (!R3D.isPoint) {
    if (next) update(S, { play: true });
    else stopPlay();
    if (next && metresNow() === null) moveWing(0);
    if (next && (R3D.cameraMode === 'overview' || R3D.cameraMode === 'free')) R3D.cameraMode = 'chase';
  }
  ctrl?.setState({ playing: next });
  render();
}

export function cycleReliefSpeed(): void {
  const next = nextSpeed(R3D.speedX);
  R3D.speedX = next;
  ctrl?.setState({ speedX: next });
  render();
}

export function pickReliefMode(mode: Route3DCameraMode): void {
  R3D.cameraMode = mode;
  if (mode === 'overview') R3D.activeAnchor = 'overview';
  if (mode === 'stand') R3D.menu = null;
  update(S, { fromLaunch: mode === 'stand' });
  ctrl?.setState({ cameraMode: mode });
  render();
}

export function pickReliefAnchor(id: string): void {
  const anchor = R3D.data?.anchors.find(a => a.id === id);
  if (!anchor) return;
  R3D.activeAnchor = anchor.id;
  R3D.menu = null;
  if (anchor.kind === 'overview') pickReliefMode('overview');
  else {
    const hour = hours.find(h => h.metres === anchor.metres);
    if (hour) {
      if (R3D.playing) toggleReliefPlay();
      update(S, { t: hour.t });
    }
    ctrl?.jumpTo({ metres: anchor.metres });
    render();
  }
}

export function toggleReliefMenu(arg: string): void {
  const next = (arg || null) as Route3DMenu;
  R3D.menu = R3D.menu === next ? null : next;
  render();
}

export function toggleReliefLift(): void {
  R3D.showLift = !R3D.showLift;
  render();
}

export function setReliefBasemap(next: Route3DBasemap): void {
  R3D.basemap = next;
  render();
}

export function setReliefQuality(next: Route3DQuality): void {
  R3D.quality = next;
  ctrl?.setState({ quality: next });
  render();
}
