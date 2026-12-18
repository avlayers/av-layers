import { SKY_COVER_TIERS, type LayerId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import { precipWindowHours, type PinnedBuild, type UnitSystem } from '@av/client';
import { themeOption, type MapTheme } from '../../themes/registry';
import { LIGHTNING_MODELS } from '@av/contracts/model-options';
import { cloudContourOpacity, CLOUD_CONTOUR_STROKE } from '../sky/cloud-contour-style';
import { BOLT_FILL, BOLT_POINTS, BOLT_RIM, LIGHTNING_BOLT_PX, LIGHTNING_DIAMOND_PX, LIGHTNING_RIM_PX } from '../sky/bolt-shape';
import type { PreviewCommands } from '../../app/preview-commands';
import { fixture } from '../../app/services';
import type { PreviewStore } from '../../stores/app-store';
import { controlsDisabled } from '../forecast/forecast-model';
import { HAZARD_RED, HAZARD_RIM, LAUNCH_GREEN, UNKNOWN_RING } from '../sites/launch-fit';
import { fieldOf } from './field-overlays';
import { fieldNotes, legendModel, linesNote, type LegendModel } from './legend-model';

interface KeyProps {
  readonly build: PinnedBuild | null;
  readonly frame: string | null;
  readonly layer: LayerId | null;
  readonly theme: MapTheme;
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
  readonly ascentOnly: boolean;
  /** Convergence lines draw: the Convergence key lists their levels. */
  readonly linesVisible: boolean;
  readonly units: UnitSystem;
  readonly disabled: boolean;
  readonly opacity: number;
  readonly onOpacity: (value: number) => void;
  readonly onOpacityStart: () => void;
  readonly onOpacityReset: () => void;
  readonly onAscentOnly: (ascentOnly: boolean) => void;
}

interface ResolvedKeyProps extends KeyProps {
  readonly model: LegendModel | null;
}

function ScaleStops(props: { model: LegendModel }) {
  return (
    <div>
      <p class="key-title">{props.model.title}</p>
      <div class="key-ramp" data-banded={props.model.banded ? '' : undefined}>
        {props.model.stops.map((stop, index) => (
          <div key={index} class="key-stop">
            <span style={{ '--swatch-bg': stop.color }} />
            <span>{stop.label}</span>
          </div>
        ))}
      </div>
      {props.model.veil ? (
        <p class="key-veil"><span class="mini-chip"><i style={{ '--swatch-bg': props.model.veil.color }} />{props.model.veil.label}</span></p>
      ) : null}
      {props.model.marks ? (
        <p class="key-veil">{props.model.marks.map(mark => <span key={mark.label} class="mini-chip"><i style={{ '--swatch-bg': mark.color }} />{mark.label}</span>)}</p>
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

/** Cloud shading and total-cover contour key, shared by the Field key and the Clouds key sheet. */
function CloudKey(props: { theme: MapTheme; coarseClouds?: boolean }) {
  const cloudTheme = themeOption(props.theme), cloudStops = cloudTheme.cloudLegend, contours = cloudTheme.cloudContours;
  const contourOpacity = cloudContourOpacity(cloudTheme.cloudStyle);
  return (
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
  );
}

/** Precipitation rate and storm symbol key, shared by the Field key and the Precip key sheet. */
function PrecipKey(props: { build: PinnedBuild | null; frame: string | null; theme: MapTheme }) {
  const rainStops = themeOption(props.theme).rainLegend;
  const precip = precipLegendMeta(props.build, props.frame);
  // Products that can mark model lightning key both storm symbols, larger.
  const lightning = props.build !== null && LIGHTNING_MODELS.includes(props.build.manifest.model);
  return (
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
  );
}

function LayerKeyBody(props: ResolvedKeyProps) {
  const { siteMarker, textHalo } = themeOption(props.theme).basemap;
  const opacityPct = `${Math.round(props.opacity * 100)}%`;

  return (
    <div class="key-body">
      <div class="key-rows">
        <label class="opacity-label key-row" aria-label="Layer opacity">
          <span class="key-row-title">Opacity</span>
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
          <div class="key-scale">
            <ScaleStops model={props.model} />
          </div>
        ) : null}
        {/* Ascent only belongs to the up/down field, the only layer that draws sink. */}
        {props.model?.ascentOnly !== undefined ? (
          <label id="ascent-only" class="key-row">
            <input type="checkbox" checked={props.ascentOnly} disabled={props.disabled} onChange={event => props.onAscentOnly((event.currentTarget as HTMLInputElement).checked)} />
            <span>Ascent only</span>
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
      {props.cloudsVisible ? <CloudKey theme={props.theme} coarseClouds={props.coarseClouds} /> : null}
      {props.rainVisible ? <PrecipKey build={props.build} frame={props.frame} theme={props.theme} /> : null}
      {props.isobarsVisible ? (
        <p id="legend-isobars"><strong>Isobars:</strong> 2 hPa, bold 4</p>
      ) : null}
      <div id="legend-launches" class="mini-scale-block">
        <p class="mini-scale-label">Launches</p>
        <div class="mini-scale-row">
          <span class="mini-chip">
            <svg class="mini-site" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill={LAUNCH_GREEN} stroke={textHalo} stroke-width="1.5" /></svg>
            Wind on
          </span>
          <span class="mini-chip">
            <svg class="mini-site" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill={textHalo} stroke={LAUNCH_GREEN} stroke-width="2" /></svg>
            Check
          </span>
          <span class="mini-chip">
            <svg class="mini-site" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill={siteMarker} stroke={textHalo} stroke-width="1.5" /></svg>
            Plain
          </span>
          <span class="mini-chip">
            <svg class="mini-site" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill={siteMarker} stroke={textHalo} stroke-width="1.5" opacity="0.4" /></svg>
            Wind off
          </span>
          <span class="mini-chip">
            <svg class="mini-site" viewBox="0 0 14 14" aria-hidden="true">
              <polygon points="7,1.5 12.5,11.5 1.5,11.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linejoin="round" />
              <polygon points="7,1.5 12.5,11.5 1.5,11.5" fill={HAZARD_RED} stroke={HAZARD_RIM} stroke-width="1.2" stroke-linejoin="round" />
            </svg>
            Hazard
          </span>
          <span class="mini-chip">
            <svg class="mini-site" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke={UNKNOWN_RING} stroke-width="1.6" stroke-dasharray="3 1.6" /></svg>
            Unchecked
          </span>
        </div>
      </div>
    </div>
  );
}

const BOLT_SVG = BOLT_POINTS.join(' ');
// The level-3 diamond in a unit square: its face inside the rim (√2 times the rim at the tips), and the bolt centred on it.
const RIM = LIGHTNING_RIM_PX * Math.SQRT2 / LIGHTNING_DIAMOND_PX, BOLT_SPAN = LIGHTNING_BOLT_PX / LIGHTNING_DIAMOND_PX;
const DIAMOND_FACE = `0.5,${RIM} ${1 - RIM},0.5 0.5,${1 - RIM} ${RIM},0.5`;
const DIAMOND_BOLT = `translate(${(1 - BOLT_SPAN) / 2} ${(1 - BOLT_SPAN) / 2}) scale(${BOLT_SPAN})`;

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

/** What the key shows for the store's picture: the drawn layer, its ramp, notes and the overlay keys. */
function keyProps(store: PreviewStore, commands: PreviewCommands): ResolvedKeyProps {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, overlay = store.view.overlay.value;
  const notices = store.view.notices.value, displayed = overlay.displayed;
  const notes = fieldNotes(intent, forecast.build, fixture), cloudNote = displayed?.layer === 'surface-lcl-msl' && intent.liftVisible ? notices.cloudNote : '';
  const props: KeyProps = {
    build: displayed?.build ?? null, frame: displayed?.frame ?? forecast.selectedFrame ?? null, layer: displayed?.layer ?? null, theme: intent.theme,
    cloudsVisible: intent.cloudsVisible, coarseClouds: notices.skyStatus.coarseClouds, rainVisible: intent.rainVisible, isobarsVisible: intent.isobarsVisible,
    linesNote: linesNote(intent, notes, displayed),
    // Offered over another Field only; Convergence draws the same layer again, as Terrain and wave says.
    onShowConvergence: notes.linesBlocked && fieldOf(intent.requestedLayer) !== 'bl-convergence' ? () => commands.selectLayer('bl-convergence') : undefined,
    fieldNote: notes.field || cloudNote, ascentOnly: intent.ascentOnly, linesVisible: intent.convergenceLinesVisible && !intent.peeking, units: intent.units,
    disabled: controlsDisabled(forecast), opacity: intent.opacity, onOpacity: commands.setOpacity,
    onOpacityStart: commands.beginOpacityGesture, onOpacityReset: commands.resetOpacityGesture, onAscentOnly: commands.setAscentOnly
  };
  const model = cachedLegendModel(props.build, props.layer, props.units, props.theme, props.ascentOnly, props.linesVisible);
  return { ...props, model };
}

/** The layer key (Field ramp, opacity, notes, overlays), or one overlay's key when `overlay` is set. */
export function LayerKey({ store, commands, overlay, note }: { store: PreviewStore; commands: PreviewCommands; overlay?: 'clouds' | 'rain'; note?: string | null }) {
  if (!overlay) return <LayerKeyBody {...keyProps(store, commands)} />;
  const intent = store.view.intent.value, forecast = store.view.forecast.value, displayed = store.view.overlay.value.displayed;
  const build = displayed?.build ?? forecast.build ?? null, frame = displayed?.frame ?? forecast.selectedFrame ?? null;
  return (
    <div class="key-body">
      {note ? <p id="legend-field-note">{note}</p> : null}
      {overlay === 'clouds' ? <CloudKey theme={intent.theme} coarseClouds={store.view.notices.value.skyStatus.coarseClouds} /> : <PrecipKey build={build} frame={frame} theme={intent.theme} />}
    </div>
  );
}
