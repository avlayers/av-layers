/** Unified Windmark v2 3D Flight Console: integrated telemetry/hour strip, clean 4-part dock & calm popovers. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { passingAt, pointName, signed } from '@av/pilot';
import { Icon } from '@av/ui';
import {
  ROUTE3D_COMPACT_ROUTE_MODES,
  ROUTE3D_POINT_MODES,
  ROUTE3D_ROUTE_MODES,
  varioToneOf,
  type Route3DAnchor,
  type Route3DBasemap,
  type Route3DCameraMode,
  type Route3DData,
  type Route3DQuality,
  type Route3DTelemetry
} from '@av/route3d/contract';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { metresNow, routeNow } from '../route/flight.ts';
import { AlertsPopover, OptionsPopover, StopsPopover } from './route3d-menus.tsx';

type OpenMenu = 'stops' | 'alerts' | 'options' | null;

function playLabelFor(playing: boolean, isPoint: boolean): string {
  if (playing) return 'Pause';
  return isPoint ? 'Day' : 'Fly';
}

function modesFor(isPoint: boolean, compact: boolean) {
  if (isPoint) return ROUTE3D_POINT_MODES;
  return compact ? ROUTE3D_COMPACT_ROUTE_MODES : ROUTE3D_ROUTE_MODES;
}

function TelemetryStrip({
  playing,
  telemetry,
  wide
}: {
  readonly playing: boolean;
  readonly telemetry: Route3DTelemetry;
  readonly wide: boolean;
}) {
  const fmt = format();
  const flown = routeNow();
  const pass = flown ? passingAt(flown, metresNow() ?? telemetry.metres) : null;
  const clock = pass ? fmt.clock(pass.t) : fmt.clock(S.t);

  return (
    <div class="r3d-strip r3d-mono" data-live={playing ? '' : undefined} aria-label="Flight telemetry">
      <span class="r3d-clock">
        <i class="r3d-live" data-on={playing ? '' : undefined} aria-hidden="true" />
        <b>{clock}</b>
      </span>
      <span class="r3d-metrics">
        <span title="Ground speed">
          <b>{fmt.wind(telemetry.groundSpeedMps)}</b>
          <small>{`${fmt.units.wind} ${pointName(telemetry.courseDeg)}`}</small>
        </span>
        <span class="r3d-vario" data-vario={varioToneOf(telemetry.varioMps)} title="Climb / sink">
          <b>{signed(telemetry.varioMps, fmt.climb)}</b>
          <small>{fmt.units.climb}</small>
        </span>
        <span title="Altitude">
          <b>{fmt.height(telemetry.altM)}</b>
          <small>{fmt.units.height}</small>
        </span>
        {wide && (
          <span title="Height above ground">
            +{fmt.height(telemetry.aglM)}
            <small>AGL</small>
          </span>
        )}
        {wide && (
          <span title="Wind aloft">
            <small>{pointName(telemetry.windFromDeg)}</small>
            {fmt.wind(telemetry.windSpeedMps)}
            <small>{fmt.units.wind}</small>
          </span>
        )}
      </span>
    </div>
  );
}

function HourStrip({
  anchors,
  activeId,
  onPick
}: {
  readonly anchors: readonly Route3DAnchor[];
  readonly activeId: string;
  readonly onPick: (a: Route3DAnchor) => void;
}) {
  const hours = anchors.filter(a => a.kind !== 'overview');
  if (hours.length === 0) return null;
  return (
    <nav class="r3d-strip r3d-hours" aria-label="Day hours">
      {hours.map(a => (
        <button
          key={a.id}
          type="button"
          class="r3d-hour"
          data-tone={a.tone}
          data-on={activeId === a.id ? '' : undefined}
          onClick={() => onPick(a)}
        >
          <i class="r3d-dot" aria-hidden="true" />
          <span>{a.label}</span>
        </button>
      ))}
    </nav>
  );
}

function useDismissMenu(menu: OpenMenu, rootRef: { current: HTMLDivElement | null }, close: () => void): void {
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu, rootRef, close]);
}

function MenuTriggers({
  menu,
  hasStops,
  alertCount,
  alertTone,
  compact,
  onMenu
}: {
  readonly menu: OpenMenu;
  readonly hasStops: boolean;
  readonly alertCount: number;
  readonly alertTone: Route3DAnchor['tone'] | null;
  readonly compact: boolean;
  readonly onMenu: (next: 'stops' | 'alerts' | 'options') => void;
}) {
  return (
    <div class="r3d-group">
      {hasStops && (
        <button
          type="button"
          class="r3d-btn"
          data-on={menu === 'stops' ? '' : undefined}
          aria-expanded={menu === 'stops'}
          aria-haspopup="menu"
          onClick={() => onMenu('stops')}
        >
          Stops
        </button>
      )}
      {alertCount > 0 && (
        <button
          type="button"
          class="r3d-btn r3d-alerts-btn"
          data-tone={alertTone ?? 'care'}
          data-on={menu === 'alerts' ? '' : undefined}
          aria-expanded={menu === 'alerts'}
          aria-haspopup="menu"
          aria-label={`${alertCount} course alerts`}
          onClick={() => onMenu('alerts')}
        >
          <i class="r3d-dot" data-tone={alertTone ?? 'care'} aria-hidden="true" />
          <span>{compact ? String(alertCount) : 'Alerts'}</span>
        </button>
      )}
      <button
        type="button"
        class="r3d-btn r3d-icon"
        data-on={menu === 'options' ? '' : undefined}
        aria-expanded={menu === 'options'}
        aria-haspopup="menu"
        aria-label="3D display options"
        onClick={() => onMenu('options')}
      >
        <Icon id="settings" size="sm" />
      </button>
    </div>
  );
}

function ConsoleBar({
  p,
  menu,
  hasStops,
  alertCount,
  alertTone,
  onMenu
}: {
  readonly p: FlightConsoleProps;
  readonly menu: OpenMenu;
  readonly hasStops: boolean;
  readonly alertCount: number;
  readonly alertTone: Route3DAnchor['tone'] | null;
  readonly onMenu: (next: 'stops' | 'alerts' | 'options') => void;
}) {
  const compact = p.freeW < 450;
  const modes = modesFor(p.isPoint, compact);
  const cueFollow = !p.isPoint && p.cameraMode === 'free';

  return (
    <div class="r3d-bar" role="toolbar" aria-label="3D flight controls">
      <div class="r3d-group">
        <button
          type="button"
          class="r3d-play"
          data-on={p.playing ? '' : undefined}
          aria-pressed={p.playing}
          onClick={p.onPlay}
        >
          <Icon id={p.playing ? 'pause' : 'play'} size="sm" />
          <span>{playLabelFor(p.playing, p.isPoint)}</span>
        </button>
        <button
          type="button"
          class="r3d-btn r3d-mono r3d-speed"
          data-on={p.playing ? '' : undefined}
          aria-label="Playback speed"
          onClick={p.onSpeed}
        >
          {`${p.speedX}×`}
        </button>
      </div>
      <div class="r3d-seg" role="group" aria-label="Camera view">
        {modes.map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            aria-pressed={p.cameraMode === mode}
            data-on={p.cameraMode === mode ? '' : undefined}
            data-cue={cueFollow && mode === 'chase' ? '' : undefined}
            onClick={() => p.onMode(mode)}
          >
            {label}
          </button>
        ))}
      </div>
      <MenuTriggers
        menu={menu}
        hasStops={hasStops}
        alertCount={alertCount}
        alertTone={alertTone}
        compact={compact}
        onMenu={onMenu}
      />
    </div>
  );
}

interface FlightConsoleProps {
  readonly isPoint: boolean;
  readonly freeW: number;
  readonly data: Route3DData | null;
  readonly telemetry: Route3DTelemetry | null;
  readonly activeAnchor: string;
  readonly playing: boolean;
  readonly speedX: number;
  readonly cameraMode: Route3DCameraMode;
  readonly quality: Route3DQuality;
  readonly liftOn: boolean;
  readonly basemap: Route3DBasemap;
  readonly online: boolean;
  readonly onPlay: () => void;
  readonly onSpeed: () => void;
  readonly onMode: (mode: Route3DCameraMode) => void;
  readonly onPickAnchor: (anchor: Route3DAnchor) => void;
  readonly onLift: () => void;
  readonly onBasemap: (next: Route3DBasemap) => void;
  readonly onQuality: (next: Route3DQuality) => void;
}

export function FlightConsole(p: FlightConsoleProps) {
  const [menu, setMenu] = useState<OpenMenu>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useDismissMenu(menu, rootRef, () => setMenu(null));

  const anchors = p.data?.anchors ?? [];
  const stops = anchors.filter(a => a.kind !== 'overview' && a.kind !== 'hazard');
  const alerts = anchors.filter(a => a.kind === 'hazard');
  const hasStops = !p.isPoint && stops.length > 0;
  const worstAlert = alerts.find(a => a.tone === 'no') ?? alerts[0];

  return (
    <div class="r3d-bottom-stack" ref={rootRef}>
      {menu === 'stops' && hasStops && (
        <StopsPopover stops={stops} activeId={p.activeAnchor} onPick={p.onPickAnchor} onClose={() => setMenu(null)} />
      )}
      {menu === 'alerts' && alerts.length > 0 && (
        <AlertsPopover
          alerts={alerts}
          activeId={p.activeAnchor}
          onPick={p.onPickAnchor}
          onClose={() => setMenu(null)}
        />
      )}
      {menu === 'options' && (
        <OptionsPopover
          isPoint={p.isPoint}
          online={p.online}
          liftOn={p.liftOn}
          basemap={p.basemap}
          quality={p.quality}
          cameraMode={p.cameraMode}
          onLift={p.onLift}
          onBasemap={p.onBasemap}
          onQuality={p.onQuality}
          onStand={() => p.onMode('stand')}
          onClose={() => setMenu(null)}
        />
      )}
      <div class="r3d-console" data-live={p.playing ? '' : undefined}>
        {!p.isPoint && p.telemetry && (
          <TelemetryStrip playing={p.playing} telemetry={p.telemetry} wide={p.freeW >= 480} />
        )}
        {p.isPoint && anchors.length > 1 && (
          <HourStrip anchors={anchors} activeId={p.activeAnchor} onPick={p.onPickAnchor} />
        )}
        <ConsoleBar
          p={p}
          menu={menu}
          hasStops={hasStops}
          alertCount={p.isPoint ? 0 : alerts.length}
          alertTone={worstAlert?.tone ?? null}
          onMenu={next => setMenu(m => (m === next ? null : next))}
        />
      </div>
    </div>
  );
}
