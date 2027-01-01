/** V2-native 3D Route, Launch & Glide Explorer powered by the shared `@av/route3d` engine. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { sceneGaps } from '@av/route3d/console';
import { Loading } from '@av/ui';
import { useGlideParts } from './open.ts';
import { useBeat } from '../parts/hooks.ts';
import { free3DGeometry } from './bridge.ts';
import { FlightConsole } from './route3d-chrome.tsx';
import { currentTelemetry, mountRoute3DHost, prepareRoute3DView, syncRoute3DView } from './route3d-host.ts';
import '@av/route3d/console.css';
import './route3d.css';

type Session = ReturnType<typeof prepareRoute3DView>;

/** The flight's console; a route without a forecast has no flight to play. */
function Dock({ s, width }: { readonly s: Session; readonly width: number }) {
  useBeat();
  if (!s.isPoint && s.data?.mode !== 'route') return null;
  return (
    <FlightConsole
      isPoint={s.isPoint}
      width={width}
      anchors={s.data?.anchors ?? []}
      metres={s.selectedMetres}
      telemetry={currentTelemetry()}
      activeAnchor={s.activeAnchor === 'overview' && s.cameraMode !== 'overview' ? '' : s.activeAnchor}
      playing={s.playing}
      speedX={s.speedX}
      cameraMode={s.cameraMode}
      quality={s.quality}
      liftOn={s.showLift}
      basemap={s.basemap ?? s.data?.theme.basemap ?? 'satellite'}
      hasSatellite={Boolean(s.data?.theme.online && s.data.theme.imagery)}
      menu={s.menu}
    />
  );
}

export function Route3DStage() {
  const hostRef = useRef<HTMLDivElement>(null);
  useGlideParts();
  const s = prepareRoute3DView();
  const geo = free3DGeometry(s.layout);
  const lacks = sceneGaps(s.data, s.groundStatus);

  useLayoutEffect(() => {
    const host = hostRef.current;
    return host ? mountRoute3DHost(host) : undefined;
  }, []);
  useLayoutEffect(() => syncRoute3DView(s), [s]);

  return (
    <div
      class="relief route3d-stage"
      data-live={s.ready ? '' : undefined}
      data-waits={s.ready ? undefined : ''}
      style={{ '--r3d-cx': `${geo.cx}px`, '--r3d-free-w': `${geo.w}px`, '--r3d-bottom': `${geo.bottom}px` }}
      ref={hostRef}
    >
      {!s.ready && <Loading label="Loading 3D view" />}
      {lacks && <span class="relief-lack">{lacks}</span>}
      {s.ready && <Dock s={s} width={geo.w} />}
    </div>
  );
}
