/** Imperative mount, session state, host-event bindings, and command handlers for V2's `@av/route3d` stage. */
import { xy } from '@av/pilot';
import {
  ROUTE3D_SPEEDS,
  type Route3DBasemap,
  type Route3DCameraMode,
  type Route3DController,
  type Route3DData,
  type Route3DQuality,
  type Route3DTelemetry
} from '@av/route3d/contract';
import { act, endDraw, isStill, onBeat, placeText, render, S } from '@av/state';
import { onResize } from '../dom/measure.ts';
import { opening } from '../map/tools.ts';
import { covered, onCover, type Cover } from '../parts/pane/index.ts';
import { metresNow } from '../route/flight.ts';
import { moveWing } from '../route/wing.ts';
import { compute3DPadding, coverFlatMap, giveUp, noteMiddle, setRoute3DController, turnCompass } from './bridge.ts';
import { openView } from './open.ts';
import { buildV2Route3DData } from './route3d-adapter.ts';
import { buildV2Point3DData } from './route3d-point-adapter.ts';

export type ReliefMenu = 'stops' | 'alerts' | 'options' | null;

interface ReliefSessionState {
  ready: boolean;
  playing: boolean;
  speedX: number;
  cameraMode: Route3DCameraMode;
  quality: Route3DQuality;
  activeAnchor: string;
  telemetry: Route3DTelemetry | null;
  basemap: Route3DBasemap | null;
  showLift: boolean;
  menu: ReliefMenu;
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

function defaultQuality(): Route3DQuality {
  return typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 'low' : 'medium';
}

function initialCameraMode(isPoint: boolean): Route3DCameraMode {
  if (!isPoint && S.play) return 'chase';
  return S.fromLaunch ? 'stand' : 'overview';
}

function buildActiveData(basemap: Route3DBasemap | null, showLift: boolean): BuiltActive {
  const open = openView();
  if (open.kind === 'route') {
    return { isPoint: false, data: buildV2Route3DData(basemap, showLift), hours: [], selectedMetres: metresNow() ?? 0 };
  }
  const pt = buildV2Point3DData(open, basemap);
  return { isPoint: true, data: pt.data, hours: pt.hours, selectedMetres: pt.selectedMetres };
}

function dataSignature(d: Route3DData | null): string {
  if (!d) return '';
  return `${d.mode}|${d.routeKey}|${d.startMs}|${d.endMs}|${Math.round(d.totalMetres)}|${d.theme.basemap}|${d.theme.isDark}|${d.windUnit ?? ''}|${d.heightUnit ?? ''}|${d.heightRef ?? ''}|${d.layers.wind}|${d.layers.lift ?? true}|${d.layers.airspace}|${d.airspace.length}|${d.landmarks.length}|${d.glidePath?.length ?? 0}|${d.groundOverlay?.key ?? ''}|${d.lacks ?? ''}`;
}

const R3D: ReliefSessionState = {
  ready: false,
  playing: false,
  speedX: 32,
  cameraMode: 'overview',
  quality: 'medium',
  activeAnchor: 'overview',
  telemetry: null,
  basemap: null,
  showLift: true,
  menu: null,
  isPoint: false,
  data: null,
  layout: covered()
};

let ctrl: Route3DController | null = null;
let lastFrom3dM = -1;
let lastDataSig = '';
let prevIsPoint: boolean | null = null;
let hours: readonly { readonly t: number; readonly metres: number }[] = [];
const northRef = { current: 0 };

function syncMetresToHost(metres: number): void {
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
    S.t = near.t;
    render();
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
    S.fromLaunch = isStand;
    render();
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

/** Syncs the latest V2 view/weather data into the mounted `@av/route3d` viewer during draw. */
export function prepareRoute3DView(): ReliefSessionState {
  const active = buildActiveData(R3D.basemap, R3D.showLift);
  R3D.isPoint = active.isPoint;
  R3D.data = active.data;
  hours = active.hours;
  if (prevIsPoint !== null && prevIsPoint !== active.isPoint) {
    R3D.playing = false;
    R3D.activeAnchor = 'overview';
    R3D.cameraMode = 'overview';
    R3D.menu = null;
    ctrl?.setState({ playing: false, cameraMode: 'overview', metres: active.selectedMetres });
  }
  prevIsPoint = active.isPoint;
  const sig = dataSignature(active.data);
  if (active.data && ctrl && sig !== lastDataSig) {
    lastDataSig = sig;
    ctrl.updateData(active.data);
    if (S.relief === 'open') endDraw();
  }
  if (active.isPoint && !R3D.playing && Math.abs(active.selectedMetres - lastFrom3dM) > 25) {
    lastFrom3dM = active.selectedMetres;
    ctrl?.setState({ metres: active.selectedMetres });
  }
  if (!active.isPoint && S.play !== R3D.playing) {
    R3D.playing = S.play;
    ctrl?.setState({ playing: S.play });
  }
  return R3D;
}

function initMountedViewer(next: Route3DController): void {
  ctrl = next;
  setRoute3DController(next);
  R3D.ready = true;
  const initial = buildActiveData(R3D.basemap, R3D.showLift);
  R3D.isPoint = initial.isPoint;
  R3D.data = initial.data;
  hours = initial.hours;
  prevIsPoint = initial.isPoint;
  if (initial.data) {
    lastDataSig = dataSignature(initial.data);
    next.updateData(initial.data);
  }
  const mode = initialCameraMode(initial.isPoint);
  R3D.cameraMode = mode;
  next.setState({
    metres: initial.selectedMetres,
    playing: !initial.isPoint && S.play,
    speedX: R3D.speedX,
    cameraMode: mode,
    quality: R3D.quality,
    reducedMotion: isStill(),
    padding: compute3DPadding(covered())
  });
  if (S.relief === 'open') endDraw();
  render();
}

/** Mounts `@av/route3d` into `host`, covers the flat map, and returns its teardown function. */
export function mountRoute3DHost(host: HTMLDivElement): () => void {
  let alive = true;
  Object.assign(R3D, {
    ready: false,
    playing: !openView().spot && S.play,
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
  lastDataSig = '';
  prevIsPoint = null;
  northRef.current = 0;

  const uncover = coverFlatMap(northRef);
  const stopEvents = bindHostEvents();

  void import('@av/route3d')
    .then(({ createRoute3DViewer }) => {
      if (!alive) return;
      const next = createRoute3DViewer(host, {
        onMetresChange: syncMetresToHost,
        onTelemetry(t) {
          R3D.telemetry = t;
          render();
        },
        onPlayingChange(nextPlay) {
          R3D.playing = nextPlay;
          if (!R3D.isPoint && S.play !== nextPlay) S.play = nextPlay;
          render();
        },
        onCameraChange: handleCameraChange,
        onAnchorClick(id) {
          R3D.activeAnchor = id;
          render();
        },
        onLandmarkClick({ kind, id, lat, lon }) {
          if (kind === 'launch') act(opening(xy(lat, lon), `pin:${id.slice('launch-'.length)}`));
        },
        onTerrainTap: (lat, lon) => act(`tap:${placeText(xy(lat, lon))}`),
        onError: giveUp
      });
      if (next.works3d) initMountedViewer(next);
    })
    .catch(() => {
      if (alive) giveUp('3D view not loaded');
    });

  return () => {
    alive = false;
    stopEvents();
    uncover();
    setRoute3DController(null);
    ctrl?.dispose();
    ctrl = null;
    R3D.ready = false;
    R3D.menu = null;
  };
}

/** Dismisses an open console popover when tapping outside `root` or pressing Escape. */
export function bindReliefMenuDismiss(root: HTMLDivElement): () => void {
  const onDown = (e: PointerEvent) => {
    if (R3D.menu && !root.contains(e.target as Node)) {
      R3D.menu = null;
      render();
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (R3D.menu && e.key === 'Escape') {
      R3D.menu = null;
      render();
    }
  };
  window.addEventListener('pointerdown', onDown);
  window.addEventListener('keydown', onKey);
  return () => {
    window.removeEventListener('pointerdown', onDown);
    window.removeEventListener('keydown', onKey);
  };
}

export function toggleReliefPlay(): void {
  const next = !R3D.playing;
  R3D.playing = next;
  if (!R3D.isPoint) {
    S.play = next;
    if (next && metresNow() === null) moveWing(0);
    if (next && (R3D.cameraMode === 'overview' || R3D.cameraMode === 'free')) R3D.cameraMode = 'chase';
  }
  ctrl?.setState({ playing: next });
  render();
}

export function cycleReliefSpeed(): void {
  const idx = ROUTE3D_SPEEDS.indexOf(R3D.speedX as (typeof ROUTE3D_SPEEDS)[number]);
  const next = ROUTE3D_SPEEDS[(idx + 1) % ROUTE3D_SPEEDS.length]!;
  R3D.speedX = next;
  ctrl?.setState({ speedX: next });
  render();
}

export function pickReliefMode(mode: Route3DCameraMode): void {
  R3D.cameraMode = mode;
  if (mode === 'overview') R3D.activeAnchor = 'overview';
  if (mode === 'stand') R3D.menu = null;
  S.fromLaunch = mode === 'stand';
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
    ctrl?.jumpTo({ metres: anchor.metres });
    render();
  }
}

export function toggleReliefMenu(arg: string): void {
  const next = (arg || null) as ReliefMenu;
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
