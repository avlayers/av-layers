/** Popovers for Windmark v2's unified 3D Flight Console: Route Stops/Alerts & 3D Display options. */
import { Icon } from '@av/ui';
import {
  ROUTE3D_QUALITIES,
  type Route3DAnchor,
  type Route3DBasemap,
  type Route3DCameraMode,
  type Route3DQuality
} from '@av/route3d/contract';

export function StopsPopover({
  stops,
  activeId,
  onPick,
  onClose
}: {
  readonly stops: readonly Route3DAnchor[];
  readonly activeId: string;
  readonly onPick: (a: Route3DAnchor) => void;
  readonly onClose: () => void;
}) {
  return (
    <div class="r3d-pop" role="menu" aria-label="Route stops">
      <div class="r3d-pop-head">
        <span>Jump to stop</span>
        <button type="button" class="r3d-pop-x" aria-label="Close" onClick={onClose}>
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
            onClick={() => {
              onPick(a);
              onClose();
            }}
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
  activeId,
  onPick,
  onClose
}: {
  readonly alerts: readonly Route3DAnchor[];
  readonly activeId: string;
  readonly onPick: (a: Route3DAnchor) => void;
  readonly onClose: () => void;
}) {
  return (
    <div class="r3d-pop" role="menu" aria-label="Alerts on course">
      <div class="r3d-pop-head">
        <span>Alerts on course</span>
        <button type="button" class="r3d-pop-x" aria-label="Close" onClick={onClose}>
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
            onClick={() => {
              onPick(a);
              onClose();
            }}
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
  readonly onLift: () => void;
  readonly onBasemap: (next: Route3DBasemap) => void;
  readonly onQuality: (next: Route3DQuality) => void;
  readonly onStand: () => void;
  readonly onClose: () => void;
}

export function OptionsPopover(p: OptionsPopoverProps) {
  return (
    <div class="r3d-pop r3d-pop-opts" role="menu" aria-label="3D display options">
      <div class="r3d-pop-head">
        <span>3D display</span>
        <button type="button" class="r3d-pop-x" aria-label="Close" onClick={p.onClose}>
          <Icon id="close" size="xs" />
        </button>
      </div>
      {!p.isPoint && (
        <div class="r3d-opt-row">
          <span>Top of lift rings</span>
          <button type="button" class="r3d-toggle" data-on={p.liftOn ? '' : undefined} onClick={p.onLift}>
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
              onClick={() => p.onBasemap('satellite')}
            >
              Satellite
            </button>
            <button type="button" data-on={p.basemap === 'topo' ? '' : undefined} onClick={() => p.onBasemap('topo')}>
              Topo
            </button>
          </div>
        </div>
      )}
      <div class="r3d-opt-row">
        <span>Clouds</span>
        <div class="r3d-seg">
          {ROUTE3D_QUALITIES.map(([q, label]) => (
            <button key={q} type="button" data-on={p.quality === q ? '' : undefined} onClick={() => p.onQuality(q)}>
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
            onClick={() => {
              p.onStand();
              p.onClose();
            }}
          >
            Stand
          </button>
        </div>
      )}
    </div>
  );
}
