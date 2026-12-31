/** V2-native 3D Route, Launch & Glide Explorer powered by the shared `@av/route3d` engine. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Loading } from '@av/ui';
import {
  ROUTE3D_SPEEDS,
  type Route3DBasemap,
  type Route3DCameraMode,
  type Route3DController,
  type Route3DQuality,
  type Route3DTelemetry
} from '@av/route3d/contract';
import { endDraw } from '../core/feed.ts';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { covered, type Cover } from '../parts/pane/index.ts';
import { metresNow } from '../route/flight.ts';
import { moveWing } from '../route/wing.ts';
import { coverFlatMap, free3DGeometry, setRoute3DController } from './bridge.ts';
import { openView } from './open.ts';
import { FlightConsole } from './route3d-chrome.tsx';
import {
  bindHostEvents,
  buildActiveData,
  cycleNext,
  dataSignature,
  defaultQuality,
  mountViewer,
  type BuiltActive
} from './route3d-host.ts';
import './route3d.css';

interface SessionSyncOpts {
  readonly ctrlRef: { current: Route3DController | null };
  readonly lastFrom3dM: { current: number };
  readonly lastDataSig: { current: string };
  readonly active: BuiltActive;
  readonly playing: boolean;
  readonly setPlaying: (v: boolean) => void;
  readonly setCurMetres: (m: number) => void;
  readonly setActiveAnchor: (id: string) => void;
  readonly setCameraMode: (m: Route3DCameraMode) => void;
}

function useSessionSync({
  ctrlRef,
  lastFrom3dM,
  lastDataSig,
  active,
  playing,
  setPlaying,
  setCurMetres,
  setActiveAnchor,
  setCameraMode
}: SessionSyncOpts) {
  const prevIsPoint = useRef<boolean | null>(null);
  const sig = dataSignature(active.data);

  useEffect(() => {
    if (prevIsPoint.current !== null && prevIsPoint.current !== active.isPoint) {
      setPlaying(false);
      setActiveAnchor('overview');
      setCameraMode('overview');
      ctrlRef.current?.setState({ playing: false, cameraMode: 'overview', metres: active.selectedMetres });
    }
    prevIsPoint.current = active.isPoint;
  }, [active.isPoint, active.selectedMetres, ctrlRef, setPlaying, setActiveAnchor, setCameraMode]);

  useEffect(() => {
    if (active.data && ctrlRef.current && sig !== lastDataSig.current) {
      lastDataSig.current = sig;
      ctrlRef.current.updateData(active.data);
      if (S.relief === 'open') endDraw();
    }
    if (active.isPoint && !playing && Math.abs(active.selectedMetres - lastFrom3dM.current) > 25) {
      lastFrom3dM.current = active.selectedMetres;
      setCurMetres(active.selectedMetres);
      ctrlRef.current?.setState({ metres: active.selectedMetres });
    }
    if (!active.isPoint && S.play !== playing) {
      setPlaying(S.play);
      ctrlRef.current?.setState({ playing: S.play });
    }
  }, [
    active.data,
    active.isPoint,
    active.selectedMetres,
    sig,
    playing,
    ctrlRef,
    lastFrom3dM,
    lastDataSig,
    setCurMetres,
    setPlaying
  ]);
}

function useMountRoute3D(
  hostRef: { current: HTMLDivElement | null },
  init: { speedX: number; quality: Route3DQuality; basemap: Route3DBasemap | null },
  refs: {
    ctrlRef: { current: Route3DController | null };
    lastFrom3dM: { current: number };
    isPointRef: { current: boolean };
    northRef: { current: number };
    cameraModeRef: { current: Route3DCameraMode };
    hoursRef: { current: readonly { readonly t: number; readonly metres: number }[] };
  },
  setters: {
    setReady: (v: boolean) => void;
    setPlaying: (v: boolean) => void;
    setCameraMode: (m: Route3DCameraMode) => void;
    setActiveAnchor: (id: string) => void;
    setTelemetry: (t: Route3DTelemetry) => void;
    setLayout: (c: Cover) => void;
  }
) {
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let alive = true;
    const uncover = coverFlatMap(refs.northRef);
    mountViewer(
      host,
      init,
      {
        lastFrom3dM: refs.lastFrom3dM,
        isPointRef: refs.isPointRef,
        northRef: refs.northRef,
        hoursRef: refs.hoursRef,
        onReady(ctrl) {
          refs.ctrlRef.current = ctrl;
          setRoute3DController(ctrl);
          setters.setReady(true);
        },
        onPlay: setters.setPlaying,
        onMode: setters.setCameraMode,
        onAnchor: setters.setActiveAnchor,
        onMetres: () => {},
        onTelemetry: setters.setTelemetry
      },
      () => alive && Boolean(hostRef.current)
    );
    const stopEvents = bindHostEvents({
      ctrlRef: refs.ctrlRef,
      lastFrom3dM: refs.lastFrom3dM,
      isPointRef: refs.isPointRef,
      cameraModeRef: refs.cameraModeRef,
      setLayout: setters.setLayout,
      setCameraMode: setters.setCameraMode,
      setPlaying: setters.setPlaying
    });
    return () => {
      alive = false;
      stopEvents();
      uncover();
      setRoute3DController(null);
      refs.ctrlRef.current?.dispose();
      refs.ctrlRef.current = null;
    };
  }, [hostRef]); // eslint-disable-line react-hooks/exhaustive-deps
}

function useRoute3DSession(
  hostRef: { current: HTMLDivElement | null },
  basemap: Route3DBasemap | null,
  showLift: boolean
) {
  const ctrlRef = useRef<Route3DController | null>(null);
  const lastFrom3dM = useRef(-1);
  const lastDataSig = useRef('');
  const isPointRef = useRef(false);
  const northRef = useRef(0);
  const cameraModeRef = useRef<Route3DCameraMode>('overview');
  const hoursRef = useRef<readonly { readonly t: number; readonly metres: number }[]>([]);
  const initOpts = useRef({ speedX: 32, quality: defaultQuality(), basemap: null as Route3DBasemap | null });

  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(() => !openView().spot && S.play);
  const [speedX, setSpeedX] = useState(32);
  const [cameraMode, setCameraMode] = useState<Route3DCameraMode>('overview');
  const [quality, setQuality] = useState<Route3DQuality>(initOpts.current.quality);
  const [activeAnchor, setActiveAnchor] = useState('overview');
  const [telemetry, setTelemetry] = useState<Route3DTelemetry | null>(null);
  const [layout, setLayout] = useState(() => covered());

  const active = buildActiveData(basemap, showLift);
  isPointRef.current = active.isPoint;
  cameraModeRef.current = cameraMode;
  hoursRef.current = active.hours;

  useMountRoute3D(
    hostRef,
    initOpts.current,
    { ctrlRef, lastFrom3dM, isPointRef, northRef, cameraModeRef, hoursRef },
    { setReady, setPlaying, setCameraMode, setActiveAnchor, setTelemetry, setLayout }
  );
  useSessionSync({
    ctrlRef,
    lastFrom3dM,
    lastDataSig,
    active,
    playing,
    setPlaying,
    setCurMetres: () => {},
    setActiveAnchor,
    setCameraMode
  });
  return {
    ctrlRef,
    ready,
    playing,
    setPlaying,
    speedX,
    setSpeedX,
    cameraMode,
    setCameraMode,
    quality,
    setQuality,
    activeAnchor,
    setActiveAnchor,
    telemetry,
    layout,
    isPoint: active.isPoint,
    data: active.data
  };
}

export function Route3DStage() {
  const hostRef = useRef<HTMLDivElement>(null);
  const [basemap, setBasemap] = useState<Route3DBasemap | null>(null);
  const [showLift, setShowLift] = useState(true);
  const s = useRoute3DSession(hostRef, basemap, showLift);
  const geo = free3DGeometry(s.layout);
  const shownBasemap = basemap ?? s.data?.theme.basemap ?? 'satellite';
  const shownAnchor = s.activeAnchor === 'overview' && s.cameraMode !== 'overview' ? '' : s.activeAnchor;

  const pickMode = (mode: Route3DCameraMode) => {
    s.setCameraMode(mode);
    if (mode === 'overview') s.setActiveAnchor('overview');
    const isStand = mode === 'stand';
    if (S.fromLaunch !== isStand) {
      S.fromLaunch = isStand;
      render();
    }
    s.ctrlRef.current?.setState({ cameraMode: mode });
  };
  const togglePlay = () => {
    const next = !s.playing;
    s.setPlaying(next);
    if (!s.isPoint) {
      S.play = next;
      if (next && metresNow() === null) moveWing(0);
      if (next && (s.cameraMode === 'overview' || s.cameraMode === 'free')) s.setCameraMode('chase');
      render();
    }
    s.ctrlRef.current?.setState({ playing: next });
  };

  return (
    <div
      class="relief route3d-stage"
      data-live={s.ready ? '' : undefined}
      data-waits={s.ready ? undefined : ''}
      style={{ '--r3d-cx': `${geo.cx}px`, '--r3d-free-w': `${geo.w}px`, '--r3d-bottom': `${geo.bottom}px` }}
      ref={hostRef}
    >
      {!s.ready && <Loading label={s.isPoint ? 'Loading 3D view' : 'Loading 3D route'} />}
      {s.data?.lacks && <span class="relief-lack">{s.data.lacks}</span>}
      {s.ready && (
        <FlightConsole
          isPoint={s.isPoint}
          freeW={geo.w}
          data={s.data}
          telemetry={s.telemetry}
          activeAnchor={shownAnchor}
          playing={s.playing}
          speedX={s.speedX}
          cameraMode={s.cameraMode}
          quality={s.quality}
          liftOn={showLift}
          basemap={shownBasemap}
          online={s.data?.theme.online ?? true}
          onPlay={togglePlay}
          onSpeed={() => {
            const next = cycleNext(ROUTE3D_SPEEDS, s.speedX as (typeof ROUTE3D_SPEEDS)[number]);
            s.setSpeedX(next);
            s.ctrlRef.current?.setState({ speedX: next });
          }}
          onMode={pickMode}
          onPickAnchor={a => {
            s.setActiveAnchor(a.id);
            if (a.kind === 'overview') pickMode('overview');
            else s.ctrlRef.current?.jumpTo({ metres: a.metres });
          }}
          onLift={() => setShowLift(v => !v)}
          onBasemap={next => setBasemap(next)}
          onQuality={next => {
            s.setQuality(next);
            s.ctrlRef.current?.setState({ quality: next });
          }}
        />
      )}
    </div>
  );
}
