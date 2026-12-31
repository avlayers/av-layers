/** Unified V1 (`apps/preview`) 3D Flight Console matching V2's clean 4-part dock & separate Stops/Alerts/Display popovers. */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { formatAltitude, formatClimbRate, type DisplayUnits } from '@av/client';
import { compassPoint, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import {
  ROUTE3D_COMPACT_ROUTE_MODES,
  ROUTE3D_POINT_MODES,
  ROUTE3D_QUALITIES,
  ROUTE3D_ROUTE_MODES,
  varioToneOf,
  type Route3DAnchor,
  type Route3DBasemap,
  type Route3DCameraMode,
  type Route3DData,
  type Route3DQuality,
  type Route3DTelemetry
} from '@av/route3d/contract';
import { Glyph } from '../../ui/glyphs';
import { clockText } from './route-profile';

type OpenMenu = 'stops' | 'alerts' | 'options' | null;

interface V1FlightConsoleProps {
  /** Shown below the console: the credits. */
  readonly children?: ComponentChildren;
  readonly isPoint: boolean;
  readonly units: DisplayUnits;
  readonly timeZone: string;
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

function playLabelFor(playing: boolean, isPoint: boolean): string {
  if (playing) return 'Pause';
  return isPoint ? 'Day' : 'Fly';
}

function AnchorPopover({
  title,
  ariaLabel,
  items,
  isAlert,
  activeId,
  onPick,
  onClose
}: {
  readonly title: string;
  readonly ariaLabel: string;
  readonly items: readonly Route3DAnchor[];
  readonly isAlert?: boolean;
  readonly activeId: string;
  readonly onPick: (a: Route3DAnchor) => void;
  readonly onClose: () => void;
}) {
  return (
    <div class="v1-r3d-pop" role="menu" aria-label={ariaLabel}>
      <div class="v1-r3d-pop-head">
        <span>{title}</span>
        <button type="button" class="v1-r3d-pop-x" aria-label="Close" onClick={onClose}>
          <Glyph id="close" width={11} height={11} />
        </button>
      </div>
      <div class="v1-r3d-stop-grid">
        {items.map(a => (
          <button
            key={a.id}
            type="button"
            class={isAlert ? 'v1-r3d-stop-item v1-r3d-stop-alert' : 'v1-r3d-stop-item'}
            data-tone={a.tone}
            data-on={activeId === a.id ? '' : undefined}
            onClick={() => {
              onPick(a);
              onClose();
            }}
          >
            <i class="v1-r3d-dot" aria-hidden="true" />
            <b>{a.label}</b>
            {a.sub && <span class="v1-r3d-mono">{a.sub}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

function OptionsPopover({
  p,
  onClose
}: {
  readonly p: V1FlightConsoleProps;
  readonly onClose: () => void;
}) {
  return (
    <div class="v1-r3d-pop v1-r3d-pop-opts" role="menu" aria-label="3D display options">
      <div class="v1-r3d-pop-head">
        <span>3D display</span>
        <button type="button" class="v1-r3d-pop-x" aria-label="Close" onClick={onClose}>
          <Glyph id="close" width={11} height={11} />
        </button>
      </div>
      <div class="v1-r3d-opt-row">
        <span>Top of lift rings</span>
        <button type="button" class="v1-r3d-toggle" data-on={p.liftOn ? '' : undefined} onClick={p.onLift}>
          {p.liftOn ? 'On' : 'Off'}
        </button>
      </div>
      {p.online && (
        <div class="v1-r3d-opt-row">
          <span>Terrain</span>
          <div class="v1-r3d-seg">
            <button type="button" data-on={p.basemap === 'satellite' ? '' : undefined} onClick={() => p.onBasemap('satellite')}>
              Satellite
            </button>
            <button type="button" data-on={p.basemap === 'topo' ? '' : undefined} onClick={() => p.onBasemap('topo')}>
              Topo
            </button>
          </div>
        </div>
      )}
      <div class="v1-r3d-opt-row">
        <span>Clouds</span>
        <div class="v1-r3d-seg">
          {ROUTE3D_QUALITIES.map(([q, label]) => (
            <button key={q} type="button" data-on={p.quality === q ? '' : undefined} onClick={() => p.onQuality(q)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {!p.isPoint && (
        <div class="v1-r3d-opt-row">
          <span>Ground perspective</span>
          <button
            type="button"
            class="v1-r3d-toggle"
            data-on={p.cameraMode === 'stand' ? '' : undefined}
            onClick={() => {
              p.onMode('stand');
              onClose();
            }}
          >
            Stand
          </button>
        </div>
      )}
    </div>
  );
}

function TelemetryStrip({
  playing,
  telemetry,
  units,
  timeZone,
  startMs,
  wide
}: {
  readonly playing: boolean;
  readonly telemetry: Route3DTelemetry;
  readonly units: DisplayUnits;
  readonly timeZone: string;
  readonly startMs?: number;
  readonly wide: boolean;
}) {
  const windUnit = windSpeedUnitLabel(units);
  const gs = displayedWindSpeed(telemetry.groundSpeedMps, units) ?? 0;
  const wind = telemetry.windSpeedMps === null ? null : displayedWindSpeed(telemetry.windSpeedMps, units);

  return (
    <div class="v1-r3d-strip v1-r3d-mono" data-live={playing ? '' : undefined} aria-label="Flight telemetry">
      <span class="v1-r3d-clock">
        <i class="v1-r3d-live" data-on={playing ? '' : undefined} aria-hidden="true" />
        <b>{clockText(telemetry.timeMs, timeZone, startMs)}</b>
      </span>
      <span class="v1-r3d-metrics">
        <span title="Ground speed">
          <b>{gs}</b>
          <small>{`${windUnit} ${compassPoint(telemetry.courseDeg)}`}</small>
        </span>
        <span class="v1-r3d-vario" data-vario={varioToneOf(telemetry.varioMps)} title="Climb / sink">
          <b>{`${telemetry.varioMps >= 0 ? '+' : ''}${formatClimbRate(telemetry.varioMps, units)}`}</b>
        </span>
        <span title="Altitude">
          <b>{formatAltitude(telemetry.altM, units)}</b>
        </span>
        {wide && (
          <span title="Height above ground">
            +{formatAltitude(telemetry.aglM, units)}
            <small>AGL</small>
          </span>
        )}
        {wide && wind !== null && telemetry.windFromDeg !== null && (
          <span title="Wind aloft">
            <small>{compassPoint(telemetry.windFromDeg)}</small>
            {wind}
            <small>{windUnit}</small>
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
    <nav class="v1-r3d-strip v1-r3d-hours" aria-label="Day hours">
      {hours.map(a => (
        <button
          key={a.id}
          type="button"
          class="v1-r3d-hour"
          data-tone={a.tone}
          data-on={activeId === a.id ? '' : undefined}
          onClick={() => onPick(a)}
        >
          <i class="v1-r3d-dot" aria-hidden="true" />
          <span>{a.label}</span>
        </button>
      ))}
    </nav>
  );
}

export function V1FlightConsole(p: V1FlightConsoleProps) {
  const [menu, setMenu] = useState<OpenMenu>(null);
  const [winW, setWinW] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1024));
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onResize = () => setWinW(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  const anchors = p.data?.anchors ?? [];
  const stops = anchors.filter(a => a.kind !== 'overview' && a.kind !== 'hazard');
  const alerts = anchors.filter(a => a.kind === 'hazard');
  const hasStops = !p.isPoint && stops.length > 0;
  const worstAlert = alerts.find(a => a.tone === 'no') ?? alerts[0];
  const compact = winW < 480;
  const modes = p.isPoint ? ROUTE3D_POINT_MODES : compact ? ROUTE3D_COMPACT_ROUTE_MODES : ROUTE3D_ROUTE_MODES;
  const cueFollow = !p.isPoint && p.cameraMode === 'free';
  const toggleMenu = (next: 'stops' | 'alerts' | 'options') => setMenu(m => (m === next ? null : next));

  return (
    <div class="v1-r3d-bottom-stack" ref={rootRef}>
      {menu === 'stops' && hasStops && (
        <AnchorPopover
          title="Jump to stop"
          ariaLabel="Route stops"
          items={stops}
          activeId={p.activeAnchor}
          onPick={p.onPickAnchor}
          onClose={() => setMenu(null)}
        />
      )}
      {menu === 'alerts' && alerts.length > 0 && (
        <AnchorPopover
          title="Alerts on course"
          ariaLabel="Alerts on course"
          items={alerts}
          isAlert
          activeId={p.activeAnchor}
          onPick={p.onPickAnchor}
          onClose={() => setMenu(null)}
        />
      )}
      {menu === 'options' && <OptionsPopover p={p} onClose={() => setMenu(null)} />}

      <div class="v1-r3d-console" data-live={p.playing ? '' : undefined}>
        {!p.isPoint && p.telemetry && (
          <TelemetryStrip
            playing={p.playing}
            telemetry={p.telemetry}
            units={p.units}
            timeZone={p.timeZone}
            startMs={p.data?.startMs}
            wide={!compact}
          />
        )}
        {p.isPoint && anchors.length > 1 && (
          <HourStrip anchors={anchors} activeId={p.activeAnchor} onPick={p.onPickAnchor} />
        )}

        <div class="v1-r3d-bar" role="toolbar" aria-label="3D flight controls">
          <div class="v1-r3d-group">
            <button
              type="button"
              class="v1-r3d-play"
              data-on={p.playing ? '' : undefined}
              aria-pressed={p.playing}
              onClick={p.onPlay}
            >
              <Glyph id={p.playing ? 'pause-bars' : 'play'} width={11} height={11} />
              <span>{playLabelFor(p.playing, p.isPoint)}</span>
            </button>
            <button
              type="button"
              class="v1-r3d-btn v1-r3d-mono"
              data-on={p.playing ? '' : undefined}
              aria-label="Playback speed"
              onClick={p.onSpeed}
            >
              {`${p.speedX}×`}
            </button>
          </div>

          <div class="v1-r3d-seg" role="group" aria-label="Camera view">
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

          <div class="v1-r3d-group">
            {hasStops && (
              <button
                type="button"
                class="v1-r3d-btn"
                data-on={menu === 'stops' ? '' : undefined}
                aria-expanded={menu === 'stops'}
                aria-haspopup="menu"
                onClick={() => toggleMenu('stops')}
              >
                Stops
              </button>
            )}
            {!p.isPoint && alerts.length > 0 && (
              <button
                type="button"
                class="v1-r3d-btn v1-r3d-alerts-btn"
                data-tone={worstAlert?.tone ?? 'care'}
                data-on={menu === 'alerts' ? '' : undefined}
                aria-expanded={menu === 'alerts'}
                aria-haspopup="menu"
                aria-label={`${alerts.length} course alerts`}
                onClick={() => toggleMenu('alerts')}
              >
                <i class="v1-r3d-dot" data-tone={worstAlert?.tone ?? 'care'} aria-hidden="true" />
                <span>{compact ? String(alerts.length) : 'Alerts'}</span>
              </button>
            )}
            <button
              type="button"
              class="v1-r3d-btn v1-r3d-icon"
              data-on={menu === 'options' ? '' : undefined}
              aria-expanded={menu === 'options'}
              aria-haspopup="menu"
              aria-label="3D display options"
              onClick={() => toggleMenu('options')}
            >
              <Glyph id="settings" width={14} height={14} />
            </button>
          </div>
        </div>
      </div>
      {p.children}
    </div>
  );
}
