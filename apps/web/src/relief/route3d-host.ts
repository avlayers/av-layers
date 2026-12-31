/** Imperative mount, host-event bindings, and data builders for V2's `@av/route3d` stage. */
import { xy } from '@av/pilot';
import type {
  Route3DBasemap,
  Route3DCameraMode,
  Route3DController,
  Route3DData,
  Route3DQuality,
  Route3DTelemetry
} from '@av/route3d/contract';
import { endDraw } from '../core/feed.ts';
import { onBeat, render } from '../core/frames.ts';
import { isStill } from '../core/motion.ts';
import { act } from '../core/run.ts';
import { onResize } from '../core/size.ts';
import { S } from '../core/state.ts';
import { covered, onCover, type Cover } from '../parts/pane/index.ts';
import { metresNow } from '../route/flight.ts';
import { moveWing } from '../route/wing.ts';
import { compute3DPadding, giveUp, noteMiddle, turnCompass } from './bridge.ts';
import { openView } from './open.ts';
import { buildV2Route3DData } from './route3d-adapter.ts';
import { buildV2Point3DData } from './route3d-point-adapter.ts';

export function defaultQuality(): Route3DQuality {
  return typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 'low' : 'medium';
}

function initialCameraMode(isPoint: boolean): Route3DCameraMode {
  if (!isPoint && S.play) return 'chase';
  return S.fromLaunch ? 'stand' : 'overview';
}

export interface BuiltActive {
  readonly isPoint: boolean;
  readonly data: Route3DData | null;
  readonly hours: readonly { readonly t: number; readonly metres: number }[];
  readonly selectedMetres: number;
}

export function buildActiveData(basemap: Route3DBasemap | null, showLift: boolean): BuiltActive {
  const open = openView();
  if (open.kind === 'route') {
    return { isPoint: false, data: buildV2Route3DData(basemap, showLift), hours: [], selectedMetres: metresNow() ?? 0 };
  }
  const pt = buildV2Point3DData(open, basemap);
  return { isPoint: true, data: pt.data, hours: pt.hours, selectedMetres: pt.selectedMetres };
}

interface MountCallbacks {
  readonly lastFrom3dM: { current: number };
  readonly isPointRef: { current: boolean };
  readonly northRef: { current: number };
  readonly hoursRef: { current: readonly { readonly t: number; readonly metres: number }[] };
  readonly onReady: (ctrl: Route3DController) => void;
  readonly onPlay: (playing: boolean) => void;
  readonly onMode: (mode: Route3DCameraMode) => void;
  readonly onAnchor: (id: string) => void;
  readonly onMetres: (m: number) => void;
  readonly onTelemetry: (t: Route3DTelemetry) => void;
}

function syncMetresToHost(metres: number, cb: MountCallbacks): void {
  cb.lastFrom3dM.current = metres;
  cb.onMetres(metres);
  if (!cb.isPointRef.current) {
    moveWing(metres);
    return;
  }
  const hrs = cb.hoursRef.current;
  if (hrs.length === 0) return;
  const near = hrs.reduce(
    (best, h) => (Math.abs(h.metres - metres) < Math.abs(best.metres - metres) ? h : best),
    hrs[0]!
  );
  if (S.t !== near.t) {
    S.t = near.t;
    render();
  }
}

export function mountViewer(
  host: HTMLDivElement,
  init: { speedX: number; quality: Route3DQuality; basemap: Route3DBasemap | null },
  cb: MountCallbacks,
  isAlive: () => boolean
): void {
  void import('@av/route3d')
    .then(({ createRoute3DViewer }) => {
      if (!isAlive()) return;
      const ctrl = createRoute3DViewer(host, {
        onMetresChange: m => syncMetresToHost(m, cb),
        onTelemetry: cb.onTelemetry,
        onPlayingChange(nextPlay) {
          cb.onPlay(nextPlay);
          if (!cb.isPointRef.current && S.play !== nextPlay) {
            S.play = nextPlay;
            render();
          }
        },
        onCameraChange(snap) {
          cb.northRef.current = snap.northDeg;
          cb.onMode(snap.mode);
          turnCompass(snap.northDeg);
          noteMiddle(xy(snap.middleLat, snap.middleLon));
          const isStand = snap.mode === 'stand';
          if (S.fromLaunch !== isStand) {
            S.fromLaunch = isStand;
            render();
          }
        },
        onAnchorClick: cb.onAnchor,
        onTerrainTap: (lat, lon) => act(`tap:${xy(lat, lon).join()}`),
        onError: giveUp
      });
      if (!ctrl.works3d) return;
      cb.onReady(ctrl);
      const initial = buildActiveData(init.basemap, true);
      if (initial.data) ctrl.updateData(initial.data);
      ctrl.setState({
        metres: initial.selectedMetres,
        playing: !initial.isPoint && S.play,
        speedX: init.speedX,
        cameraMode: initialCameraMode(initial.isPoint),
        quality: init.quality,
        reducedMotion: isStill(),
        padding: compute3DPadding(covered())
      });
      if (S.relief === 'open') endDraw();
    })
    .catch(() => {
      if (isAlive()) giveUp('3D view not loaded');
    });
}

interface HostEventOpts {
  readonly ctrlRef: { current: Route3DController | null };
  readonly lastFrom3dM: { current: number };
  readonly isPointRef: { current: boolean };
  readonly cameraModeRef: { current: Route3DCameraMode };
  readonly setLayout: (c: Cover) => void;
  readonly setCameraMode: (m: Route3DCameraMode) => void;
  readonly setPlaying: (v: boolean) => void;
}

export function bindHostEvents(o: HostEventOpts): () => void {
  const stopResize = onResize(() => {
    const cov = covered();
    o.setLayout(cov);
    o.ctrlRef.current?.resize();
    o.ctrlRef.current?.setState({ padding: compute3DPadding(cov) });
  });
  const stopCover = onCover(next => {
    o.setLayout(next);
    o.ctrlRef.current?.setState({ padding: compute3DPadding(next) });
  });
  const stopBeat = onBeat(() => {
    if (!o.isPointRef.current) {
      const m = metresNow();
      if (m !== null && Math.abs(m - o.lastFrom3dM.current) > 25) {
        o.lastFrom3dM.current = m;
        // Scrubbing the 2D route profile pauses active playback & snaps Overview/Free -> Follow right onto the pilot!
        const snapFollow = o.cameraModeRef.current === 'overview' || o.cameraModeRef.current === 'free';
        if (!S.play) o.setPlaying(false);
        if (snapFollow) {
          o.cameraModeRef.current = 'chase';
          o.setCameraMode('chase');
        }
        o.ctrlRef.current?.setState({
          metres: m,
          ...(!S.play ? { playing: false } : {}),
          ...(snapFollow ? { cameraMode: 'chase' } : {})
        });
      }
    }
  });
  return () => {
    stopResize();
    stopCover();
    stopBeat();
  };
}

export function dataSignature(d: Route3DData | null): string {
  if (!d) return '';
  return `${d.mode}|${d.routeKey}|${d.startMs}|${d.endMs}|${Math.round(d.totalMetres)}|${d.theme.basemap}|${d.theme.isDark}|${d.windUnit ?? ''}|${d.heightUnit ?? ''}|${d.heightRef ?? ''}|${d.layers.wind}|${d.layers.lift ?? true}|${d.layers.airspace}|${d.airspace.length}|${d.landmarks.length}|${d.glidePath?.length ?? 0}|${d.groundOverlay?.key ?? ''}|${d.lacks ?? ''}`;
}

export function cycleNext<T>(list: readonly T[], current: T): T {
  return list[(list.indexOf(current) + 1) % list.length]!;
}
