/** One 3D flight console for v1 and v2: readout or hour strip, play, camera, and popovers. Styled by `console.css`. */
import type { ComponentChildren } from 'preact';
import {
  HOUR_METRES,
  ROUTE3D_QUALITIES,
  varioToneOf,
  type Route3DAnchor,
  type Route3DBasemap,
  type Route3DCameraMode,
  type Route3DQuality,
  type Route3DTelemetry
} from './contract.ts';

export type Route3DMenu = 'stops' | 'alerts' | 'options' | null;
export type Route3DIcon = 'play' | 'pause' | 'settings' | 'warn';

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
        {t.aglM > 0 && t.varioMps !== null && (
          <span class="r3d-vario" data-vario={varioToneOf(t.varioMps)} title="Climb">
            <b>{text.vario}</b>
            <small>{text.varioUnit}</small>
          </span>
        )}
        {t.aglM > 0 && (
          <span title="Top of lift">
            <b>{text.alt}</b>
            <small>{text.altUnit}</small>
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
  /** Below the console: the credits. */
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

function Strip({ t, text, wide, playing }: { readonly t: Route3DTelemetry; readonly text: Route3DReadout; readonly wide: boolean; readonly playing: boolean }) {
  return (
    <div class="r3d-strip r3d-mono" aria-label="Flight telemetry">
      <span class="r3d-clock">
        <i class="r3d-live" data-on={on(playing)} aria-hidden="true" />
        <b>{text.clock}</b>
      </span>
      <span class="r3d-metrics">
        <span title="Ground speed">
          <b>{text.speed}</b>
          <small>{`${text.speedUnit} ${text.course}`}</small>
        </span>
        {t.varioMps !== null && (
          <span class="r3d-vario" data-vario={varioToneOf(t.varioMps)} title="Climb">
            <b>{text.vario}</b>
            <small>{text.varioUnit}</small>
          </span>
        )}
        <span title="Glide ratio over ground">
          <b>{t.glideRatio === null ? '–' : t.glideRatio.toFixed(1)}</b>
          <small>L/D</small>
        </span>
        <span title="Altitude">
          <b>{text.alt}</b>
          <small>{text.altUnit}</small>
        </span>
        {wide && (
          <span title="Above ground">
            {`+${text.agl}`}
            <small>AGL</small>
          </span>
        )}
        {wide && text.wind !== null && text.windFrom !== null && (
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
    <nav class="r3d-strip r3d-hours" aria-label="Hours">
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
    </div>
  );
}

function Bar(p: Route3DConsoleProps & { readonly hasStops: boolean; readonly alerts: readonly Route3DAnchor[] }) {
  const modes = p.isPoint ? POINT_MODES : ROUTE_MODES;
  const worst = p.alerts.find(a => a.tone === 'no') ?? p.alerts[0];
  const menuButton = (menu: Exclude<Route3DMenu, null>) => ({
    'data-on': on(p.menu === menu),
    'aria-expanded': p.menu === menu,
    'aria-haspopup': 'dialog' as const
  });
  return (
    <div class="r3d-bar" role="toolbar" aria-label="3D controls">
      <div class="r3d-group">
        <button type="button" class="r3d-btn r3d-play" data-on={on(p.playing)} aria-pressed={p.playing} data-act="relief-play">
          {p.icon(p.playing ? 'pause' : 'play')}
          <span>{p.playing ? 'Pause' : p.isPoint ? 'Day' : 'Fly'}</span>
        </button>
        <button type="button" class="r3d-btn r3d-mono r3d-speed" data-live={on(p.playing)} aria-label="Playback speed" data-act="relief-speed">
          {`${p.speedX}×`}
        </button>
      </div>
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
      <div class="r3d-group">
        {p.hasStops && (
          <button type="button" class="r3d-btn" {...menuButton('stops')} data-act="relief-menu:stops">
            Stops
          </button>
        )}
        {worst && (
          <button
            type="button"
            class="r3d-btn r3d-alerts"
            data-tone={worst.tone}
            {...menuButton('alerts')}
            aria-label={`${p.alerts.length} alerts`}
            data-act="relief-menu:alerts"
          >
            {p.icon('warn')}
            <span class="r3d-mono">{p.alerts.length}</span>
          </button>
        )}
        <button type="button" class="r3d-btn r3d-icon" {...menuButton('options')} aria-label="3D display" data-act="relief-menu:options">
          {p.icon('settings')}
        </button>
      </div>
    </div>
  );
}

/** The console under the 3D view. Taps carry `data-act` (`relief-play`, `relief-mode:chase`, …); `onAct` receives them. `dismissMenuOn` closes its popover. */
export function Route3DConsole(p: Route3DConsoleProps) {
  const stops = p.anchors.filter(a => a.kind !== 'overview' && a.kind !== 'hazard');
  const alerts = p.isPoint ? [] : p.anchors.filter(a => a.kind === 'hazard');
  const hasStops = !p.isPoint && stops.length > 0;
  const onAct = p.onAct;
  const onClick = onAct
    ? (e: MouseEvent) => {
        const text = (e.target as Element).closest<HTMLElement>('[data-act]')?.dataset['act'];
        if (text) onAct(text);
      }
    : undefined;

  return (
    <div class="r3d-bottom-stack" onClick={onClick}>
      {p.menu === 'stops' && hasStops && <Anchors label="Stops" items={stops} activeId={p.activeAnchor} />}
      {p.menu === 'alerts' && alerts.length > 0 && <Anchors label="Alerts" items={alerts} activeId={p.activeAnchor} />}
      {p.menu === 'options' && <Options {...p} />}
      <div class="r3d-console" data-live={on(p.playing)}>
        {!p.isPoint && p.telemetry && <Strip t={p.telemetry} text={p.readout(p.telemetry)} wide={p.width >= 480} playing={p.playing} />}
        {p.isPoint && p.telemetry && <PlaceStrip t={p.telemetry} text={p.readout(p.telemetry)} icon={p.icon} />}
        {p.isPoint && stops.length > 1 && <Hours hours={stops} metres={p.metres} />}
        <Bar {...p} hasStops={hasStops} alerts={alerts} />
      </div>
      {p.children}
    </div>
  );
}
