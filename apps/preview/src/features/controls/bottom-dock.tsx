import type { LayerId } from '@av/contracts/layers';
import type { PinnedBuild, UnitSystem } from '@av/client';
import type { PointViewMode } from '@av/windgram';
import { themeOption, type MapTheme } from '../../themes/registry';
import { Glyph } from '../../ui/glyphs';
import type { AltitudeReference } from '../../layers/registry';
import { liftLayerFor } from '../../layers/registry';
import type { PreviewCommands } from '../../app/preview-commands';
import { fixture } from '../../app/services';
import type { PreviewStore } from '../../stores/app-store';
import { controlsDisabled } from '../forecast/forecast-model';
import { legendRangeSummary, spectrumGradientCss, timeReadout } from './bottom-dock-model';
import { REFERENCE_OFF, rowField } from './field-overlays';
import { fieldNotes, legendModel, linesNote, type LegendModel } from './legend-model';

interface DockProps {
  readonly build: PinnedBuild | null;
  readonly layer: LayerId | null;
  readonly theme: MapTheme;
  readonly liftVisible: boolean;
  readonly cloudsVisible: boolean;
  readonly rainVisible: boolean;
  readonly isobarsVisible: boolean;
  /** What the convergence lines over another field show, or why they cannot draw; null without lines. */
  readonly linesNote: string | null;
  /** Switches the Field to Convergence; offered when lines cannot draw here but the fill can. */
  readonly onShowConvergence?: () => void;
  /** Why the pilot's chosen field is not drawn on this build, or empty. */
  readonly fieldNote: string;
  readonly ascentOnly: boolean;
  readonly units: UnitSystem;
  readonly reference: AltitudeReference;
  /** Why AGL/MSL does not apply to the shown Field; the switch stays in place, dimmed. */
  readonly referenceOff: string | null;
  readonly onHint?: (text: string) => void;
  readonly disabled: boolean;
  readonly opacity: number;
  readonly scaleWidth: number;
  readonly scaleText: string;
  readonly frameStatus: string;
  readonly quality: string;
  readonly windActive: boolean;
  readonly overviewReady: number;
  readonly overviewTotal: number;
  readonly detailReady: number;
  readonly preparationLimited: boolean;
  readonly selectedIndex: number;
  readonly frameCount: number;
  readonly timestamp: string;
  readonly onReference: (reference: AltitudeReference) => void;
  readonly onPrepareLayer: (layer: 'lift' | LayerId) => void;
  readonly onOpacity: (value: number) => void;
  readonly onOpacityStart: () => void;
  readonly onOpacityReset: () => void;
  readonly onAscentOnly: (ascentOnly: boolean) => void;
}

interface ResolvedDockProps extends DockProps {
  readonly model: LegendModel | null;
  readonly unitLabel: string;
}

function ReferenceToggle(props: {
  reference: AltitudeReference;
  referenceOff: string | null;
  disabled: boolean;
  onReference: (reference: AltitudeReference) => void;
  onPrepareLayer: (layer: 'lift' | LayerId) => void;
}) {
  return (
    <div id="reference" class="reference" role="group" aria-label="Lift reference" hidden={props.referenceOff !== null}>
      {(['agl', 'msl'] as const).map(reference => (
        <button
          key={reference}
          id={`ref-${reference}`}
          type="button"
          class="ref"
          aria-pressed={props.reference === reference}
          disabled={props.disabled}
          onPointerEnter={() => props.onPrepareLayer(liftLayerFor(reference))}
          onFocus={() => props.onPrepareLayer(liftLayerFor(reference))}
          onPointerDown={() => props.onPrepareLayer(liftLayerFor(reference))}
          onClick={() => props.onReference(reference)}
        >{reference.toUpperCase()}</button>
      ))}
    </div>
  );
}

function ScaleStops(props: { model: LegendModel }) {
  return (
    <div class="ribbon-main">
      <p class="ribbon-title">{props.model.title}</p>
      <div class="ribbon-scale">
        {props.model.stops.map((stop, index) => (
          <div key={index} class="ribbon-stop">
            <span style={{ '--swatch-bg': stop.color }} />
            <span>{stop.label}</span>
          </div>
        ))}
      </div>
      {props.model.veil ? (
        <p class="ribbon-veil"><span class="mini-chip"><i style={{ '--swatch-bg': props.model.veil.color }} />{props.model.veil.label}</span></p>
      ) : null}
    </div>
  );
}

function LayerKeyBody(props: ResolvedDockProps) {
  const cloudStops = themeOption(props.theme).cloudLegend;
  const rainStops = themeOption(props.theme).rainLegend;
  const opacityPct = `${Math.round(props.opacity * 100)}%`;

  return (
    <div class="ribbon-key-body pop-body">
      <div class="capsule-popover-controls">
        <div class="capsule-popover-row">
          <span class="lift-units">{props.unitLabel}</span>
          <ReferenceToggle
            reference={props.reference}
            referenceOff={props.referenceOff}
            disabled={props.disabled}
            onReference={props.onReference}
            onPrepareLayer={props.onPrepareLayer}
          />
        </div>
        <label class="opacity-label capsule-opacity-row" aria-label="Layer opacity">
          <span class="capsule-opacity-title">Opacity</span>
          <input
            id="opacity" class="opacity"
            aria-label="Layer opacity"
            type="range" min="0" max="1" step="0.05"
            value={props.opacity}
            disabled={props.disabled}
            onPointerDown={props.onOpacityStart}
            onInput={event => props.onOpacity(Number((event.currentTarget as HTMLInputElement).value))}
            onChange={props.onOpacityReset}
          />
          <span class="opacity-readout">{opacityPct}</span>
        </label>
        {props.model ? (
          <div class="capsule-popover-scale">
            <ScaleStops model={props.model} />
          </div>
        ) : null}
        {/* Ascent only belongs to the up/down field, the only layer that draws sink. */}
        {props.model?.ascentOnly !== undefined ? (
          <label id="ascent-only" class="capsule-opacity-row">
            <input type="checkbox" checked={props.ascentOnly} disabled={props.disabled} onChange={event => props.onAscentOnly((event.currentTarget as HTMLInputElement).checked)} />
            <span>Ascent only <kbd>S</kbd></span>
          </label>
        ) : null}
      </div>
      {props.fieldNote ? <p id="legend-field-note">{props.fieldNote}</p> : null}
      {props.model ? (
        <>
          {props.model.reference ? <p id="legend-reference">{props.model.reference}</p> : null}
          {props.model.noLift ? <p id="legend-no-lift">{props.model.noLift}</p> : null}
          {props.model.cutoff ? <p id="legend-cutoff">{props.model.cutoff}</p> : null}
        </>
      ) : null}
      {props.linesNote ? (
        <div id="legend-convergence-lines" class="mini-scale-block">
          <p class="mini-scale-label">Convergence lines</p>
          <p>{props.linesNote}</p>
          {props.onShowConvergence ? <button id="show-convergence-field" type="button" class="key-action" disabled={props.disabled} onClick={props.onShowConvergence}>Show Convergence</button> : null}
        </div>
      ) : null}
      {props.cloudsVisible ? (
        <div class="mini-scale-block">
          <p class="mini-scale-label">Cloud cover (%)</p>
          <div class="mini-scale-row">
            {cloudStops.map(stop => (
              <span key={stop.label} class="mini-chip">
                <i style={{ '--swatch-bg': stop.color }} />
                {stop.label}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {props.rainVisible ? (
        <div class="mini-scale-block">
          <p class="mini-scale-label">Rain</p>
          <div class="mini-scale-row">
            {rainStops.map(stop => (
              <span key={stop.label} class="mini-chip">
                <i style={{ '--swatch-bg': stop.color }} />
                {stop.label}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {props.isobarsVisible ? (
        <p id="legend-isobars"><strong>Isobars:</strong> 2 hPa, bold 4</p>
      ) : null}
      <p class="legend-shortcuts"><kbd>?</kbd> shortcuts</p>
    </div>
  );
}

function CapsuleLegendChrome(props: ResolvedDockProps) {
  const { model } = props;
  const opacityPct = `${Math.round(props.opacity * 100)}%`;
  const rangeText = model ? legendRangeSummary(model.stops) : '';
  const gradient = model ? spectrumGradientCss(model.stops) : 'transparent';

  return (
    <aside id="legend" class="capsule-legend" hidden={!model}>
      <div
        class="capsule-spectrum-lip"
        data-muted={props.liftVisible ? undefined : ''}
        style={{ '--swatch-bg': gradient }}
        aria-hidden="true"
      />
      <div class="capsule-inline-controls">
        <details id="legend-key" class="pop ribbon-key capsule-key">
          <summary id="legend-key-toggle" class="capsule-key-trigger" title="Layer key and opacity" aria-label={`Layer key${rangeText ? ` ${rangeText}` : ''}, opacity ${opacityPct}`}>
            {/* The layer's own colour ramp is the icon; the label lives in aria-label and the tooltip. */}
            <span class="capsule-key-swatch" style={{ '--swatch-bg': gradient }} aria-hidden="true" />
          </summary>
          <LayerKeyBody {...props} />
        </details>
        {(
          // Both references stay visible with the active one filled, so it reads as a two-way switch; off the Lift field it stays, dimmed.
          <div class="capsule-ref-seg" role="group" aria-label="Lift reference">
            {props.referenceOff ? <span id="reference-off" class="sr-only">{props.referenceOff}</span> : null}
            {(['agl', 'msl'] as const).map(reference => (
              <button
                key={reference}
                type="button"
                class="capsule-ref-option"
                aria-pressed={props.reference === reference}
                aria-disabled={props.referenceOff ? 'true' : undefined}
                aria-describedby={props.referenceOff ? 'reference-off' : undefined}
                disabled={props.disabled}
                title={props.referenceOff ?? (reference === 'agl' ? 'Lift above ground level' : 'Lift above mean sea level')}
                onPointerEnter={() => { if (!props.referenceOff) props.onPrepareLayer(liftLayerFor(reference)); }}
                onFocus={() => { if (!props.referenceOff) props.onPrepareLayer(liftLayerFor(reference)); }}
                onPointerDown={() => { if (!props.referenceOff) props.onPrepareLayer(liftLayerFor(reference)); }}
                onClick={() => { if (props.referenceOff) props.onHint?.(props.referenceOff); else if (props.reference !== reference) props.onReference(reference); }}
              >{reference.toUpperCase()}</button>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}

let legendCache: {
  build: PinnedBuild;
  layer: LayerId;
  units: UnitSystem;
  theme: MapTheme;
  ascentOnly: boolean;
  model: LegendModel | null;
} | null = null;

function cachedLegendModel(
  build: PinnedBuild | null,
  layer: LayerId | null,
  units: UnitSystem,
  theme: MapTheme,
  ascentOnly: boolean
): LegendModel | null {
  if (!build || !layer) return null;
  if (
    legendCache
    && legendCache.build === build
    && legendCache.layer === layer
    && legendCache.units === units
    && legendCache.theme === theme
    && legendCache.ascentOnly === ascentOnly
  ) {
    return legendCache.model;
  }
  const model = legendModel(build, layer, units, theme, ascentOnly);
  legendCache = { build, layer, units, theme, ascentOnly, model };
  return model;
}

const DAY_VIEWS: readonly { readonly mode: PointViewMode; readonly label: string; readonly glyph: 'day' | 'days' }[] = [
  { mode: '1d', label: '1 day', glyph: 'day' },
  { mode: '3d', label: '3 days', glyph: 'days' }
];

/** The Windgram's 1 day | 3 days switch, on the day row's top edge; CSS shows it while the Windgram has day views. */
function DayViewSwitch(props: { mode: PointViewMode; hidden: boolean; onMode?: (mode: PointViewMode) => void }) {
  return (
    <div class="day-views" role="group" aria-label="Windgram days" hidden={props.hidden}>
      {DAY_VIEWS.map(view => (
        <button key={view.mode} type="button" class="day-view" aria-pressed={props.mode === view.mode} onClick={() => props.onMode?.(view.mode)}>
          <Glyph id={view.glyph} width={view.glyph === 'day' ? 9 : 13} height={11} />{view.label}
        </button>
      ))}
    </div>
  );
}

/** The map scale, the layer key, AGL/MSL, the timeline host and, while the Windgram is open, its bar and day switch. */
export function BottomDock({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, overlay = store.view.overlay.value;
  const notices = store.view.notices.value, displayed = overlay.displayed;
  const notes = fieldNotes(intent, forecast.build, fixture), time = timeReadout(forecast);
  const props: DockProps = {
    build: displayed?.build ?? null, layer: displayed?.layer ?? null, theme: intent.theme,
    liftVisible: intent.liftVisible, cloudsVisible: intent.cloudsVisible, rainVisible: intent.rainVisible, isobarsVisible: intent.isobarsVisible,
    linesNote: linesNote(intent, notes, displayed),
    // Offered over another Field only; Convergence draws the same layer again, as Terrain and wave says.
    onShowConvergence: notes.linesBlocked && rowField(intent.requestedLayer) !== 'bl-convergence' ? () => commands.selectLayer('bl-convergence') : undefined,
    fieldNote: notes.field, ascentOnly: intent.ascentOnly, units: intent.units, reference: intent.reference,
    referenceOff: intent.customLayer !== null ? REFERENCE_OFF : null,
    onHint: commands.hint, disabled: controlsDisabled(forecast), opacity: intent.opacity,
    scaleWidth: notices.scaleWidth, scaleText: notices.scaleText, frameStatus: notices.frameStatus, quality: overlay.quality ?? 'none',
    windActive: intent.windVisible && store.view.wind.value.supported,
    overviewReady: notices.overviewReady, overviewTotal: notices.overviewTotal, detailReady: notices.detailReady, preparationLimited: notices.preparationLimited,
    selectedIndex: time.index, frameCount: time.count, timestamp: time.stamp,
    onReference: commands.selectReference, onPrepareLayer: commands.prepareLayer, onOpacity: commands.setOpacity,
    onOpacityStart: commands.beginOpacityGesture, onOpacityReset: commands.resetOpacityGesture, onAscentOnly: commands.setAscentOnly
  };
  const model = cachedLegendModel(props.build, props.layer, props.units, props.theme, props.ascentOnly);
  const altitudeUnit = props.units === 'imperial' ? 'ft' : 'm';
  const unitLabel = model?.unitLabel ?? `Lift ${altitudeUnit}`;
  const resolved: ResolvedDockProps = { ...props, model, unitLabel };
  const expanded = store.view.point.value.expanded;

  return (
    <div id="map-controls" class="map-controls">
      <div id="map-dock" class="map-dock">
        <p class="distance-scale" aria-label="Map scale" style={{ '--scale-width': `${props.scaleWidth}px` }}>{props.scaleText}</p>
        <CapsuleLegendChrome {...resolved} />
        {/* The Windgram fills this with its bar (Models, back to Top of Lift, key). */}
        <div id="windgram-bar" class="windgram-bar" hidden={!expanded} />
        <DayViewSwitch mode={intent.pointViewMode} hidden={!expanded} onMode={commands.setPointViewMode} />
        <footer class="timebar">
          <div id="compact-timeline" class="compact-timeline-host" />
          <input
            id="time" class="sr-only" aria-hidden="true" type="range" min="0" max={Math.max(0, props.frameCount - 1)} step="1"
            value={props.selectedIndex} aria-label="Forecast time" tabindex={-1}
          />
          <p id="timestamp" class="sr-only">{props.timestamp}</p>
        </footer>
        <div class="timebar-status sr-only">
          <p id="frame-status" role="status" aria-live="polite" data-quality={props.quality}>{props.frameStatus}</p>
          <p id="timeline-status" aria-hidden="true" hidden={!props.overviewTotal} data-ready={props.overviewReady} data-total={props.overviewTotal} data-detail-ready={props.detailReady}>
            Preview{props.windActive ? ' + wind' : ''} ready {props.overviewReady} / {props.overviewTotal}
            {' · '}Detail ready {props.detailReady} / {props.overviewTotal}{props.preparationLimited ? ' · Capacity limited' : ''}
          </p>
        </div>
      </div>
    </div>
  );
}
