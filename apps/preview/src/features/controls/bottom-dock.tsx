import { SKY_COVER_TIERS, type LayerId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import { precipWindowHours, type PinnedBuild, type UnitSystem } from '@av/client';
import type { PointViewMode } from '@av/windgram';
import { themeOption, type MapTheme } from '../../themes/registry';
import { Glyph } from '../../ui/glyphs';
import { LIGHTNING_MODELS } from '@av/contracts/model-options';
import { cloudContourOpacity, CLOUD_CONTOUR_STROKE } from '../sky/cloud-contour-style';
import { BOLT_FILL, BOLT_POINTS, BOLT_RIM, LIGHTNING_BOLT_PX, LIGHTNING_DIAMOND_PX, LIGHTNING_RIM_PX } from '../sky/bolt-shape';
import type { AltitudeReference } from '../../layers/registry';
import { isLiftLayer, liftLayerFor } from '../../layers/registry';
import type { PreviewCommands } from '../../app/preview-commands';
import { fixture } from '../../app/services';
import type { PreviewStore } from '../../stores/app-store';
import { controlsDisabled } from '../forecast/forecast-model';
import { legendRangeSummary, spectrumGradientCss } from './bottom-dock-model';
import { overlayStatus } from './notices-model';
import { fieldOf, referenceOff } from './field-overlays';
import { fieldNotes, legendModel, linesNote, type LegendModel } from './legend-model';

interface DockProps {
  readonly build: PinnedBuild | null;
  readonly frame: string | null;
  readonly layer: LayerId | null;
  readonly theme: MapTheme;
  readonly liftVisible: boolean;
  readonly cloudsVisible: boolean;
  readonly coarseClouds?: boolean;
  readonly rainVisible: boolean;
  readonly isobarsVisible: boolean;
  /** What the convergence lines over another field show, or why they cannot draw; null without lines. */
  readonly linesNote: string | null;
  /** Switches the Field to Convergence; offered when lines cannot draw here but the fill can. */
  readonly onShowConvergence?: () => void;
  /** Why the pilot's chosen field is not drawn on this build, or why Cloud base draws nothing in view; empty otherwise. */
  readonly fieldNote: string;
  /** The Field draws nothing in view for a reason the note gives: the strip and key swatch mute. */
  readonly drawsNothing?: boolean;
  readonly ascentOnly: boolean;
  /** Convergence lines draw: the Convergence key lists their levels. */
  readonly linesVisible: boolean;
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
  layer: LayerId | null;
  reference: AltitudeReference;
  referenceOff: string | null;
  disabled: boolean;
  onReference: (reference: AltitudeReference) => void;
  onPrepareLayer: (layer: 'lift' | LayerId) => void;
}) {
  const prepareLift = (reference: AltitudeReference) => { if (props.layer !== null && isLiftLayer(props.layer)) props.onPrepareLayer(liftLayerFor(reference)); };
  return (
    <div id="reference" class="reference" role="group" aria-label="Altitude reference" hidden={props.referenceOff !== null}>
      {(['agl', 'msl'] as const).map(reference => (
        <button
          key={reference}
          id={`ref-${reference}`}
          type="button"
          class="ref"
          aria-pressed={props.reference === reference}
          disabled={props.disabled}
          onPointerEnter={() => prepareLift(reference)}
          onFocus={() => prepareLift(reference)}
          onPointerDown={() => prepareLift(reference)}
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
      <div class="ribbon-scale" data-banded={props.model.banded ? '' : undefined}>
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
      {props.model.marks ? (
        <p class="ribbon-veil">{props.model.marks.map(mark => <span key={mark.label} class="mini-chip"><i style={{ '--swatch-bg': mark.color }} />{mark.label}</span>)}</p>
      ) : null}
    </div>
  );
}

/** A total-cover line as the map strokes it: halo, then the dashed line with round caps. */
function ContourChip(props: { tier: keyof typeof CLOUD_CONTOUR_STROKE; color: string; halo: string; opacity: { halo: number; overcast: number } }) {
  const stroke = CLOUD_CONTOUR_STROKE[props.tier];
  return (
    <svg class="mini-line" viewBox="0 0 18 4" aria-hidden="true" data-tier={props.tier} style={{ '--swatch-bg': props.color, '--swatch-ink': props.halo }}>
      <line x1="1.5" y1="2" x2="16.5" y2="2" class="mini-line-halo" stroke-width={stroke.halo} stroke-opacity={props.opacity.halo} />
      <line x1="1.5" y1="2" x2="16.5" y2="2" stroke-width={stroke.width} stroke-opacity={props.tier === 'overcast' ? props.opacity.overcast : 1}
        stroke-dasharray={stroke.dash.map(d => +(d * stroke.width).toFixed(3)).join(' ')} />
    </svg>
  );
}

function precipLegendMeta(build: PinnedBuild | null, frameId: string | null): {
  readonly label: string;
  readonly windowH: number | null;
  readonly windowTag: string | undefined;
} {
  const activeFrame = build && frameId ? build.manifest.frames.find(f => f.id === frameId) ?? null : null;
  const windowH = build && activeFrame ? precipWindowHours(build, activeFrame) : null;
  if (windowH == null) return { label: 'Precip', windowH: null, windowTag: undefined };
  if (windowH === 0) return { label: 'Precip · instant', windowH: 0, windowTag: 'instant' };
  const rounded = Math.round(windowH * 10) / 10;
  const h = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  const outlook = windowH > 1 && build !== null && activeFrame !== null && !renderedFrames(build.manifest).some(f => f.id === activeFrame.id);
  return {
    label: outlook ? `Precip · ${h}h outlook mean` : `Precip · ${h}h mean`,
    windowH,
    windowTag: outlook ? `${h}h-outlook` : `${h}h`,
  };
}

function LayerKeyBody(props: ResolvedDockProps) {
  const cloudTheme = themeOption(props.theme), cloudStops = cloudTheme.cloudLegend, contours = cloudTheme.cloudContours;
  const contourOpacity = cloudContourOpacity(cloudTheme.cloudStyle);
  const rainStops = themeOption(props.theme).rainLegend;
  const precip = precipLegendMeta(props.build, props.frame);
  // Products that can mark model lightning key both storm symbols, larger.
  const lightning = props.build !== null && LIGHTNING_MODELS.includes(props.build.manifest.model);
  const opacityPct = `${Math.round(props.opacity * 100)}%`;

  return (
    <div class="ribbon-key-body pop-body">
      <div class="capsule-popover-controls">
        <div class="capsule-popover-row">
          <span class="lift-units">{props.unitLabel}</span>
          <ReferenceToggle
            layer={props.layer}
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
          {/* The shading and the lines answer different questions: say which is which. The shading is cloud, not
              low cloud: a model's low layer misses decks on high ground (ICON's ends at 800 hPa). */}
          <p class="mini-scale-label">Cloud{props.coarseClouds ? ' · coarse' : ''}</p>
          <div class="mini-scale-row">
            {/* A ramp without numbers: only the lines carry cover percentages. */}
            <span class="mini-chip" role="img" aria-label="Less to more cloud">
              {cloudStops.map(stop => <i key={stop.label} style={{ '--swatch-bg': stop.color }} />)}
            </span>
          </div>
          <p class="mini-scale-label">Total cover</p>
          <div class="mini-scale-row">
            <span class="mini-chip"><ContourChip tier="broken" color={contours.brokenColor} halo={contours.haloColor} opacity={contourOpacity} />{SKY_COVER_TIERS.broken}% BKN</span>
            <span class="mini-chip"><ContourChip tier="overcast" color={contours.overcastColor} halo={contours.haloColor} opacity={contourOpacity} />{SKY_COVER_TIERS.overcast}% OVC</span>
          </div>
        </div>
      ) : null}
      {props.rainVisible ? (
        <div class="mini-scale-block" data-precip-window={precip.windowTag}>
          <p class="mini-scale-label">{precip.label}</p>
          <div class="mini-scale-row">
            {rainStops.map(stop => {
              const label = precip.windowH != null && precip.windowH > 1 && stop.label === '8+ mm/h'
                ? `8+ mm/h (${Math.round(8 * precip.windowH)}+ mm / ${Math.round(precip.windowH)}h)`
                : stop.label;
              return (
                <span key={stop.label} class="mini-chip">
                  <i style={{ '--swatch-bg': stop.color }} />
                  {label}
                </span>
              );
            })}
            <span class="mini-chip" data-lightning={lightning ? '' : undefined}>
              <svg class="mini-bolt" viewBox="0 0 1 1" aria-hidden="true" style={{ '--swatch-bg': BOLT_FILL, '--swatch-ink': BOLT_RIM }}><polygon points={BOLT_SVG} /></svg>
              Storm
            </span>
            {lightning ? (
              <span class="mini-chip" data-lightning="">
                <svg class="mini-diamond" viewBox="0 0 1 1" aria-hidden="true">
                  <polygon points="0.5,0 1,0.5 0.5,1 0,0.5" fill={BOLT_RIM} />
                  <polygon points={DIAMOND_FACE} fill={BOLT_FILL} />
                  <polygon points={BOLT_SVG} fill={BOLT_RIM} transform={DIAMOND_BOLT} />
                </svg>
                Storm, model lightning
              </span>
            ) : null}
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

const BOLT_SVG = BOLT_POINTS.join(' ');
// The level-3 diamond in a unit square: its face inside the rim (√2 times the rim at the tips), and the bolt centred on it.
const RIM = LIGHTNING_RIM_PX * Math.SQRT2 / LIGHTNING_DIAMOND_PX, BOLT_SPAN = LIGHTNING_BOLT_PX / LIGHTNING_DIAMOND_PX;
const DIAMOND_FACE = `0.5,${RIM} ${1 - RIM},0.5 0.5,${1 - RIM} ${RIM},0.5`;
const DIAMOND_BOLT = `translate(${(1 - BOLT_SPAN) / 2} ${(1 - BOLT_SPAN) / 2}) scale(${BOLT_SPAN})`;

function CapsuleLegendChrome(props: ResolvedDockProps) {
  const { model } = props;
  const opacityPct = `${Math.round(props.opacity * 100)}%`;
  const rangeText = model ? legendRangeSummary(model.stops) : '';
  const gradient = model ? spectrumGradientCss(model.stops) : 'transparent';

  return (
    <aside id="legend" class="capsule-legend" hidden={!model}>
      <div
        class="capsule-spectrum-lip"
        data-muted={props.liftVisible && !props.drawsNothing ? undefined : ''}
        style={{ '--swatch-bg': gradient }}
        aria-hidden="true"
      />
      <div class="capsule-inline-controls">
        <details id="legend-key" class="pop ribbon-key capsule-key">
          <summary id="legend-key-toggle" class="capsule-key-trigger" title={props.drawsNothing ? props.fieldNote : 'Layer key and opacity'} aria-label={`Layer key${rangeText ? ` ${rangeText}` : ''}${props.drawsNothing ? `, ${props.fieldNote}` : ''}, opacity ${opacityPct}`}>
            {/* The layer's own colour ramp is the icon; the label lives in aria-label and the tooltip. */}
            <span class="capsule-key-swatch" style={{ '--swatch-bg': gradient }} aria-hidden="true" />
          </summary>
          <LayerKeyBody {...props} />
        </details>
        {(
          // Both references stay visible with the active one filled, so it reads as a two-way switch; off the Lift field it stays, dimmed.
          <div class="capsule-ref-seg" role="group" aria-label="Altitude reference">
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
                title={props.referenceOff ?? (reference === 'agl' ? 'Above ground level (A)' : 'Above mean sea level (A)')}
                onPointerEnter={() => { if (!props.referenceOff && props.layer !== null && isLiftLayer(props.layer)) props.onPrepareLayer(liftLayerFor(reference)); }}
                onFocus={() => { if (!props.referenceOff && props.layer !== null && isLiftLayer(props.layer)) props.onPrepareLayer(liftLayerFor(reference)); }}
                onPointerDown={() => { if (!props.referenceOff && props.layer !== null && isLiftLayer(props.layer)) props.onPrepareLayer(liftLayerFor(reference)); }}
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
  linesVisible: boolean;
  model: LegendModel | null;
} | null = null;

function cachedLegendModel(
  build: PinnedBuild | null,
  layer: LayerId | null,
  units: UnitSystem,
  theme: MapTheme,
  ascentOnly: boolean,
  linesVisible: boolean
): LegendModel | null {
  if (!build || !layer) return null;
  if (
    legendCache
    && legendCache.build === build
    && legendCache.layer === layer
    && legendCache.units === units
    && legendCache.theme === theme
    && legendCache.ascentOnly === ascentOnly
    && legendCache.linesVisible === linesVisible
  ) {
    return legendCache.model;
  }
  const model = legendModel(build, layer, units, theme, ascentOnly, linesVisible);
  legendCache = { build, layer, units, theme, ascentOnly, linesVisible, model };
  return model;
}

const DAY_VIEWS: readonly { readonly mode: PointViewMode; readonly label: string; readonly glyph: 'day' | 'days' }[] = [
  { mode: '1d', label: '1 day', glyph: 'day' },
  { mode: '3d', label: '3 days', glyph: 'days' }
];

/** The Windgram's 1 day | 3 days switch, on the day row's top edge; CSS shows it while the Windgram has day views. */
export function DayViewSwitch(props: { mode: PointViewMode; hidden: boolean; onMode?: (mode: PointViewMode) => void }) {
  return (
    <div class="day-views" role="group" aria-label="Windgram days" hidden={props.hidden}>
      {DAY_VIEWS.map(view => (
        <button key={view.mode} type="button" class="day-view" aria-label={view.label} data-short={view.mode} aria-pressed={props.mode === view.mode} onClick={() => props.onMode?.(view.mode)}>
          <Glyph id={view.glyph} width={view.glyph === 'day' ? 9 : 13} height={11} /><span>{view.label}</span>
        </button>
      ))}
    </div>
  );
}

/** What the key shows for the store's picture: the drawn layer, its ramp, notes and the overlay keys. */
function dockProps(store: PreviewStore, commands: PreviewCommands): ResolvedDockProps {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, overlay = store.view.overlay.value;
  const notices = store.view.notices.value, displayed = overlay.displayed;
  const notes = fieldNotes(intent, forecast.build, fixture), cloudNote = displayed?.layer === 'surface-lcl-msl' && intent.liftVisible ? notices.cloudNote : '';
  const windActive = intent.windVisible && store.view.wind.value.supported;
  const refOff = referenceOff(intent.customLayer, windActive, typeof intent.windHeight === 'number');
  const props: DockProps = {
    build: displayed?.build ?? null, frame: displayed?.frame ?? forecast.selectedFrame ?? null, layer: displayed?.layer ?? null, theme: intent.theme,
    liftVisible: intent.liftVisible, cloudsVisible: intent.cloudsVisible, coarseClouds: notices.skyStatus.coarseClouds, rainVisible: intent.rainVisible, isobarsVisible: intent.isobarsVisible,
    linesNote: linesNote(intent, notes, displayed),
    // Offered over another Field only; Convergence draws the same layer again, as Terrain and wave says.
    onShowConvergence: notes.linesBlocked && fieldOf(intent.requestedLayer) !== 'bl-convergence' ? () => commands.selectLayer('bl-convergence') : undefined,
    fieldNote: notes.field || cloudNote, drawsNothing: !notes.field && !!cloudNote, ascentOnly: intent.ascentOnly, linesVisible: intent.convergenceLinesVisible && !intent.peeking, units: intent.units,
    reference: refOff !== null && intent.customLayer === 'surface-lcl-msl' ? 'msl' : intent.reference,
    referenceOff: refOff,
    onHint: commands.hint, disabled: controlsDisabled(forecast), opacity: intent.opacity,
    scaleWidth: notices.scaleWidth, scaleText: notices.scaleText, frameStatus: overlayStatus(store.view).frameStatus, quality: overlay.quality ?? 'none',
    onReference: commands.selectReference, onPrepareLayer: commands.prepareLayer, onOpacity: commands.setOpacity,
    onOpacityStart: commands.beginOpacityGesture, onOpacityReset: commands.resetOpacityGesture, onAscentOnly: commands.setAscentOnly
  };
  const model = cachedLegendModel(props.build, props.layer, props.units, props.theme, props.ascentOnly, props.linesVisible);
  const altitudeUnit = props.units === 'imperial' ? 'ft' : 'm';
  const unitLabel = model?.unitLabel ?? `Lift ${altitudeUnit}`;
  return { ...props, model, unitLabel };
}

/** The layer key alone (ramp stops, opacity, notes, the overlay keys), for a host with its own trigger. */
export function LayerKey({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  return <LayerKeyBody {...dockProps(store, commands)} />;
}

/** The map scale, the layer key, AGL/MSL, the timeline host and, while the Windgram is open, its bar and day switch. */
export function BottomDock({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const intent = store.view.intent.value, resolved = dockProps(store, commands), props = resolved;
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
        </footer>
        <p id="frame-status" class="sr-only" role="status" aria-live="polite" data-quality={props.quality}>{props.frameStatus}</p>
      </div>
    </div>
  );
}
