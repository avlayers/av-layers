/** Popovers for Windmark v2's unified 3D Flight Console: Route Stops/Alerts & 3D Display options. */
import {
  ROUTE3D_QUALITIES,
  type Route3DAnchor,
  type Route3DBasemap,
  type Route3DCameraMode,
  type Route3DQuality
} from '@av/route3d/contract';
import { Icon } from '@av/ui';

export function StopsPopover({
  stops,
  activeId
}: {
  readonly stops: readonly Route3DAnchor[];
  readonly activeId: string;
}) {
  return (
    <div class="r3d-pop" role="menu" aria-label="Route stops">
      <div class="r3d-pop-head">
        <span>Jump to stop</span>
        <button type="button" class="r3d-pop-x" aria-label="Close" data-act="relief-menu:">
          <Icon id="close" size="xs" />
        </button>
      </div>
      <div class="r3d-stop-grid">
        {stops.map(a => (
          <button
            key={a.id}
            type="button"
            class="r3d-stop-item"
            data-tone={a.tone}
            data-on={activeId === a.id ? '' : undefined}
            data-act={`relief-anchor:${a.id}`}
          >
            <i class="r3d-dot" aria-hidden="true" />
            <b>{a.label}</b>
            {a.sub && <span class="r3d-mono">{a.sub}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

export function AlertsPopover({
  alerts,
  activeId
}: {
  readonly alerts: readonly Route3DAnchor[];
  readonly activeId: string;
}) {
  return (
    <div class="r3d-pop" role="menu" aria-label="Alerts on course">
      <div class="r3d-pop-head">
        <span>Alerts on course</span>
        <button type="button" class="r3d-pop-x" aria-label="Close" data-act="relief-menu:">
          <Icon id="close" size="xs" />
        </button>
      </div>
      <div class="r3d-stop-grid">
        {alerts.map(a => (
          <button
            key={a.id}
            type="button"
            class="r3d-stop-item r3d-stop-alert"
            data-tone={a.tone}
            data-on={activeId === a.id ? '' : undefined}
            data-act={`relief-anchor:${a.id}`}
          >
            <i class="r3d-dot" aria-hidden="true" />
            <b>{a.label}</b>
            {a.sub && <span class="r3d-mono">{a.sub}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

interface OptionsPopoverProps {
  readonly isPoint: boolean;
  readonly online: boolean;
  readonly liftOn: boolean;
  readonly basemap: Route3DBasemap;
  readonly quality: Route3DQuality;
  readonly cameraMode: Route3DCameraMode;
}

export function OptionsPopover(p: OptionsPopoverProps) {
  return (
    <div class="r3d-pop r3d-pop-opts" role="menu" aria-label="3D display options">
      <div class="r3d-pop-head">
        <span>3D display</span>
        <button type="button" class="r3d-pop-x" aria-label="Close" data-act="relief-menu:">
          <Icon id="close" size="xs" />
        </button>
      </div>
      {!p.isPoint && (
        <div class="r3d-opt-row">
          <span>Top of lift rings</span>
          <button type="button" class="r3d-toggle" data-on={p.liftOn ? '' : undefined} data-act="relief-lift">
            {p.liftOn ? 'On' : 'Off'}
          </button>
        </div>
      )}
      {p.online && (
        <div class="r3d-opt-row">
          <span>Terrain</span>
          <div class="r3d-seg">
            <button
              type="button"
              data-on={p.basemap === 'satellite' ? '' : undefined}
              data-act="relief-basemap:satellite"
            >
              Satellite
            </button>
            <button type="button" data-on={p.basemap === 'topo' ? '' : undefined} data-act="relief-basemap:topo">
              Topo
            </button>
          </div>
        </div>
      )}
      <div class="r3d-opt-row">
        <span>Clouds</span>
        <div class="r3d-seg">
          {ROUTE3D_QUALITIES.map(([q, label]) => (
            <button key={q} type="button" data-on={p.quality === q ? '' : undefined} data-act={`relief-quality:${q}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {!p.isPoint && (
        <div class="r3d-opt-row">
          <span>Ground perspective</span>
          <button
            type="button"
            class="r3d-toggle"
            data-on={p.cameraMode === 'stand' ? '' : undefined}
            data-act="relief-mode:stand"
          >
            Stand
          </button>
        </div>
      )}
    </div>
  );
}
