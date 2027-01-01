/** One 3D flight console for v1 and v2: a row with play, readout and alerts, controls that fold away, and popovers. Styled by `console.css`. */
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import {
  HOUR_METRES,
  ROUTE3D_QUALITIES,
  type Route3DAnchor,
  type Route3DBasemap,
  type Route3DCameraMode,
  type Route3DData,
  type Route3DGround,
  type Route3DQuality,
  type Route3DTelemetry
} from './contract.ts';

export type Route3DMenu = 'turnpoints' | 'alerts' | 'options' | null;
export type Route3DIcon = 'play' | 'pause' | 'settings' | 'warn';

/** Walls wait for terrain. Without it the viewer omits zones with limits above the ground. */
export function sceneGaps(data: Route3DData | null, ground: Route3DGround, coverage = data?.airspaceLack): string {
  const terrain = ground === 'absent' ? 'No terrain data' : null;
  const zones = data?.layers.airspace && data.airspace;
  let air = zones ? coverage : null;
  if (zones && ground === 'loading' && zones.length) air = 'Loading airspace';
  if (zones && (ground === 'partial' || (ground === 'absent' && zones.some(z => z.floorAgl || z.ceilingAgl)))) air = 'Partial airspace';
  return [terrain, data?.lacks !== terrain && data?.lacks, air].filter(Boolean).join(' · ');
}

/** Telemetry as the host writes it, units apart. */
export interface Route3DReadout {
  readonly clock: string;
  readonly speed: string;
  readonly speedUnit: string;
  readonly course: string;
  readonly vario: string | null;
  readonly varioUnit: string;
  readonly alt: string;
  readonly altUnit: string;
  readonly agl: string;
  readonly wind: string | null;
  readonly windFrom: string | null;
  readonly gust: string | null;
}

/** One label for each camera mode, in both apps. */
const MODE_LABEL: Readonly<Record<Route3DCameraMode, string>> = {
  overview: 'Orbit',
  chase: 'Follow',
  cockpit: 'Cockpit',
  stand: 'Launch',
  free: 'Free'
};
const ROUTE_MODES: readonly Route3DCameraMode[] = ['overview', 'chase', 'cockpit'];
const POINT_MODES: readonly Route3DCameraMode[] = ['overview', 'stand', 'chase'];

/** A place's hour: its warning, wind and gust, climb and top of lift. */
function PlaceStrip({ t, text, icon }: { readonly t: Route3DTelemetry; readonly text: Route3DReadout; readonly icon: Route3DConsoleProps['icon'] }) {
  return (
    <div class="r3d-strip r3d-mono" aria-label="Forecast">
      <span class="r3d-clock">
        {(t.verdict === 'no' || t.verdict === 'care') && (
          <i class="r3d-warn" data-tone={t.verdict}>
            {icon('warn')}
          </i>
        )}
        <b>{text.clock}</b>
      </span>
      <span class="r3d-metrics">
        {text.wind !== null && (
          <span title="Wind">
            <small>{text.windFrom}</small>
            <b>{text.wind}</b>
            {text.gust !== null && <small>G</small>}
            {text.gust !== null && <b>{text.gust}</b>}
            <small>{text.speedUnit}</small>
          </span>
        )}
        {t.aglM > 0 && (
          <span title="Top of lift">
            <b>{text.alt}</b>
            <small>{text.altUnit}</small>
          </span>
        )}
        {t.aglM > 0 && t.varioMps !== null && (
          <span class="r3d-vario" data-up={on(t.varioMps >= 0.2)} title="Climb">
            <b>{text.vario}</b>
            <small>{text.varioUnit}</small>
          </span>
        )}
      </span>
    </div>
  );
}

interface Route3DConsoleProps {
  readonly isPoint: boolean;
  /** Free width for the console, px. */
  readonly width: number;
  readonly anchors: readonly Route3DAnchor[];
  readonly activeAnchor: string;
  /** Playhead, m: the hour nearest it is the active hour. */
  readonly metres: number;
  readonly telemetry: Route3DTelemetry | null;
  readonly readout: (t: Route3DTelemetry) => Route3DReadout;
  readonly playing: boolean;
  readonly speedX: number;
  readonly cameraMode: Route3DCameraMode;
  readonly quality: Route3DQuality;
  readonly liftOn: boolean;
  readonly basemap: Route3DBasemap;
  /** Online with imagery: Satellite or Topo. */
  readonly hasSatellite: boolean;
  readonly menu: Route3DMenu;
  readonly icon: (id: Route3DIcon) => ComponentChildren;
  /** Each tap's `data-act` text; leave out where the host reads `data-act` itself. */
  readonly onAct?: ((text: string) => void) | undefined;
  /** The credits, last in the display options. */
  readonly children?: ComponentChildren;
}

/**
 * Closes an open popover on a tap outside the console or on Escape. Both stop there: the view stays open, and a tap on
 * the ground or a label does nothing else.
 * `root` is the 3D view; returns the teardown.
 */
export function dismissMenuOn(root: HTMLElement, isOpen: () => boolean, close: () => void): () => void {
  const onDown = (e: PointerEvent) => {
    const at = e.target as Element;
    if (!isOpen() || root.querySelector('.r3d-bottom-stack')?.contains(at)) return;
    close();
    if (!at.closest('.route3d-canvas, .r3d-pin')) return;
    e.stopPropagation();
    const eat = (click: Event) => {
      click.stopPropagation();
      click.preventDefault();
    };
    window.addEventListener('click', eat, { capture: true, once: true });
    window.addEventListener('pointerdown', () => window.removeEventListener('click', eat, true), { capture: true, once: true });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !isOpen()) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  return () => {
    window.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('keydown', onKey, true);
  };
}

const on = (yes: boolean): '' | undefined => (yes ? '' : undefined);

/** The flight's values, most needed first: what has no room drops from the end. */
function Strip({ t, text, wide }: { readonly t: Route3DTelemetry; readonly text: Route3DReadout; readonly wide: boolean }) {
  return (
    <div class="r3d-strip r3d-mono" aria-label="Flight telemetry">
      <span class="r3d-clock">
        <b>{text.clock}</b>
      </span>
      <span class="r3d-metrics">
        <span title="Altitude">
          <b>{text.alt}</b>
          <small>{text.altUnit}</small>
        </span>
        {t.glideRatio !== null && (
          <span title="Glide ratio over ground">
            <b>{t.glideRatio.toFixed(1)}</b>
            <small>L/D</small>
          </span>
        )}
        <span title="Ground speed">
          <b>{text.speed}</b>
          <small>{wide ? `${text.speedUnit} ${text.course}` : text.speedUnit}</small>
        </span>
        <span title="Above ground">
          {`+${text.agl}`}
          <small>AGL</small>
        </span>
        {text.wind !== null && text.windFrom !== null && (
          <span title="Wind aloft">
            <small>{text.windFrom}</small>
            {text.wind}
            <small>{text.speedUnit}</small>
          </span>
        )}
      </span>
    </div>
  );
}

function Hours({ hours, metres }: { readonly hours: readonly Route3DAnchor[]; readonly metres: number }) {
  const near = hours.find(h => Math.abs(h.metres - metres) < HOUR_METRES / 2);
  return (
    <nav class="r3d-hours" aria-label="Hours">
      {hours.map(a => (
        <button key={a.id} type="button" class="r3d-hour" data-tone={a.tone} data-on={on(a === near)} aria-pressed={a === near} data-act={`relief-anchor:${a.id}`}>
          <i class="r3d-dot" aria-hidden="true" />
          <span>{a.label}</span>
        </button>
      ))}
    </nav>
  );
}

function Anchors({ label, items, activeId }: { readonly label: string; readonly items: readonly Route3DAnchor[]; readonly activeId: string }) {
  return (
    <div class="r3d-pop" role="dialog" aria-label={label}>
      <div class="r3d-stop-grid">
        {items.map(a => (
          <button key={a.id} type="button" class="r3d-chip" data-tone={a.tone} data-on={on(activeId === a.id)} data-act={`relief-anchor:${a.id}`}>
            <i class="r3d-dot" aria-hidden="true" />
            <b>{a.label}</b>
            {a.sub && <span class="r3d-mono">{a.sub}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

function Options(p: Route3DConsoleProps) {
  const isStand = p.cameraMode === 'stand';
  return (
    <div class="r3d-pop r3d-pop-opts" role="dialog" aria-label="3D display">
      {!p.isPoint && (
        <div class="r3d-opt-row">
          <span>Lift rings</span>
          <button type="button" class="r3d-btn" aria-pressed={p.liftOn} data-on={on(p.liftOn)} data-act="relief-lift">
            {p.liftOn ? 'On' : 'Off'}
          </button>
        </div>
      )}
      {p.hasSatellite && (
        <div class="r3d-opt-row">
          <span>Terrain</span>
          <div class="r3d-seg" role="group" aria-label="Terrain">
            <button type="button" aria-pressed={p.basemap === 'satellite'} data-on={on(p.basemap === 'satellite')} data-act="relief-basemap:satellite">
              Satellite
            </button>
            <button type="button" aria-pressed={p.basemap === 'topo'} data-on={on(p.basemap === 'topo')} data-act="relief-basemap:topo">
              Topo
            </button>
          </div>
        </div>
      )}
      <div class="r3d-opt-row">
        <span>Clouds</span>
        <div class="r3d-seg" role="group" aria-label="Clouds">
          {ROUTE3D_QUALITIES.map(([q, label]) => (
            <button key={q} type="button" aria-pressed={p.quality === q} data-on={on(p.quality === q)} data-act={`relief-quality:${q}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {!p.isPoint && (
        <div class="r3d-opt-row">
          <span>Launch view</span>
          <button
            type="button"
            class="r3d-btn"
            aria-pressed={isStand}
            data-on={on(isStand)}
            data-act={isStand ? 'relief-mode:overview' : 'relief-mode:stand'}
          >
            {isStand ? 'On' : 'Off'}
          </button>
        </div>
      )}
      {p.children}
    </div>
  );
}

/** Free width, px, that holds the controls beside the readout: of a route, and of a place with its hours. */
const ROOMY = 700;
const ROOMY_HOURS = 900;
/** Free width, px, below which the controls' row fits only "TPs" (v2 needs 339 for "Turnpoints"). */
const TURNPOINTS_WORD = 360;
/** The pilot's last fold of the controls, for the next 3D view. */
let lastOpen: boolean | null = null;

const menuButton = (menu: Route3DMenu, own: Exclude<Route3DMenu, null>) => ({
  'data-on': on(menu === own),
  'aria-expanded': menu === own,
  'aria-haspopup': 'dialog' as const,
  'data-act': `relief-menu:${own}` as const
});

/** Hours, playback speed, camera, stops and display options. */
function Controls(p: Route3DConsoleProps & { readonly stops: readonly Route3DAnchor[] }) {
  const modes = p.isPoint ? POINT_MODES : ROUTE_MODES;
  return (
    <div class="r3d-controls" role="toolbar" aria-label="3D controls">
      {p.isPoint && p.stops.length > 1 && <Hours hours={p.stops} metres={p.metres} />}
      <button type="button" class="r3d-btn r3d-mono r3d-speed" data-live={on(p.playing)} aria-label="Playback speed" data-act="relief-speed">
        {`${p.speedX}×`}
      </button>
      <div class="r3d-seg" role="group" aria-label="Camera">
        {modes.map(mode => (
          <button
            key={mode}
            type="button"
            aria-pressed={p.cameraMode === mode}
            data-on={on(p.cameraMode === mode)}
            data-cue={on(!p.isPoint && p.cameraMode === 'free' && mode === 'chase')}
            data-act={`relief-mode:${mode}`}
          >
            {MODE_LABEL[mode]}
          </button>
        ))}
      </div>
      {!p.isPoint && p.stops.length > 0 && (
        <button type="button" class="r3d-btn" {...menuButton(p.menu, 'turnpoints')} aria-label="Turnpoints">
          {p.width < TURNPOINTS_WORD ? 'TPs' : 'Turnpoints'}
        </button>
      )}
      <button type="button" class="r3d-btn r3d-icon" {...menuButton(p.menu, 'options')} aria-label="3D display">
        {p.icon('settings')}
      </button>
    </div>
  );
}

/** The console under the 3D view. Taps carry `data-act` (`relief-play`, `relief-mode:chase`, …); `onAct` receives them. `dismissMenuOn` closes its popover. */
export function Route3DConsole(p: Route3DConsoleProps) {
  const isRoomy = p.width >= (p.isPoint ? ROOMY_HOURS : ROOMY);
  const [picked, setPicked] = useState(lastOpen);
  const isOpen = picked ?? isRoomy;
  const stops = p.anchors.filter(a => a.kind !== 'overview' && a.kind !== 'hazard');
  const alerts = p.isPoint ? [] : p.anchors.filter(a => a.kind === 'hazard');
  const worst = alerts.find(a => a.tone === 'no') ?? alerts[0];
  const text = p.telemetry && p.readout(p.telemetry);
  const playLabel = p.playing ? 'Pause' : p.isPoint ? 'Day' : 'Fly';
  const onAct = p.onAct;
  const onClick = onAct
    ? (e: MouseEvent) => {
        const act = (e.target as Element).closest<HTMLElement>('[data-act]')?.dataset['act'];
        if (act) onAct(act);
      }
    : undefined;

  return (
    <div class="r3d-bottom-stack" onClick={onClick}>
      {p.menu === 'turnpoints' && !p.isPoint && stops.length > 0 && <Anchors label="Turnpoints" items={stops} activeId={p.activeAnchor} />}
      {p.menu === 'alerts' && worst && <Anchors label="Alerts" items={alerts} activeId={p.activeAnchor} />}
      {p.menu === 'options' && <Options {...p} />}
      <div class="r3d-console" data-roomy={on(isRoomy)}>
        <button type="button" class="r3d-btn r3d-icon r3d-play" aria-label={playLabel} title={playLabel} data-act="relief-play">
          {p.icon(p.playing ? 'pause' : 'play')}
        </button>
        {p.telemetry &&
          text &&
          (p.isPoint ? (
            <PlaceStrip t={p.telemetry} text={text} icon={p.icon} />
          ) : (
            <Strip t={p.telemetry} text={text} wide={isRoomy} />
          ))}
        {isOpen && <Controls {...p} stops={stops} />}
        {worst && (
          <button type="button" class="r3d-btn r3d-alerts" data-tone={worst.tone} {...menuButton(p.menu, 'alerts')} aria-label={`${alerts.length} alerts`}>
            {p.icon('warn')}
            <span class="r3d-mono">{alerts.length}</span>
          </button>
        )}
        <button
          type="button"
          class="r3d-btn r3d-icon r3d-fold"
          aria-expanded={isOpen}
          aria-label="3D controls"
          data-act={p.menu ? `relief-menu:${p.menu}` : undefined}
          onClick={() => setPicked((lastOpen = !isOpen))}
        >
          <i aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
