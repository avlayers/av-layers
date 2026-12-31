import { SKY_COVER_TIERS, type LayerId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import { formatPrecipitation } from '@av/contracts/units';
import { precipWindowHours, type DisplayUnits, type PinnedBuild } from '@av/client';
import { effectiveMapTheme } from '../map/basemap';
import { themeOption, type MapTheme } from '../../themes/registry';
import { LIGHTNING_MODELS } from '@av/contracts/model-options';
import { cloudContourOpacity, CLOUD_CONTOUR_STROKE } from '../sky/cloud-contour-style';
import { BOLT_FILL, BOLT_RIM, BOLT_SVG, DIAMOND_BOLT, DIAMOND_FACE } from '../sky/bolt-shape';
import { isobarSteps } from '../sky/isobars';
import type { ComponentType } from 'preact';
import type { PreviewCommands } from '../../app/preview-commands';
import { fixture } from '../../app/services';
import type { PreviewIntent, PreviewStore } from '../../stores/app-store';
import { controlsDisabled } from '../forecast/forecast-model';
import { HAZARD_RED, HAZARD_RIM, LAUNCH_GREEN, UNKNOWN_RING } from '../sites/launch-fit';
import { cloudsPrecluded, fieldOf } from './field-overlays';
import { fieldNotes, legendModel, linesNote, type LegendModel } from './legend-model';
import type { LayerTermId } from '../../content/term-glossary';
import { TermTip } from '../../ui/term-tip';
import { useEffect, useState } from 'preact/hooks';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { ridgeStatus } from '../ridge/ridge-status';

const LAYER_TERM_IDS = new Set<string>(['usable-lift-agl', 'usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'cloud-cover-total', 'cape-jkg', 'bl-convergence', 'bl-w', 'visibility']);

function ScaleStops({ model, layer }: { model: LegendModel; layer: LayerId | null }) {
  const term = layer && LAYER_TERM_IDS.has(layer) ? layer as LayerTermId : model.term;
  return (
    <div>
      <div class="key-title">{term ? <TermTip term={term}>{model.title}</TermTip> : model.title}</div>
      <div class="key-ramp" data-banded={model.banded ? '' : undefined}>
        {model.stops.map((stop, index) => (
          <div key={index} class="key-stop"><span style={{ '--swatch-bg': stop.color }} /><span>{stop.label}</span></div>
        ))}
      </div>
      {model.veil ? <p class="key-veil"><span class="mini-chip"><i style={{ '--swatch-bg': model.veil.color }} />{model.veil.label}</span></p> : null}
      {model.marks ? (
        <div class="key-veil mini-scale-row">{model.marks.map(mark => (
          <span key={mark.label} class="mini-chip"><i style={{ '--swatch-bg': mark.color }} />{mark.term ? <TermTip term={mark.term}>{mark.label}</TermTip> : mark.label}</span>
        ))}</div>
      ) : null}
    </div>
  );
}

/** A total-cover line as the map strokes it: halo, then the dashed line with round caps. */
function ContourChip({ tier, color, halo, opacity }: { tier: keyof typeof CLOUD_CONTOUR_STROKE; color: string; halo: string; opacity: { halo: number; overcast: number } }) {
  const stroke = CLOUD_CONTOUR_STROKE[tier];
  return (
    <svg class="mini-line" viewBox="0 0 18 4" aria-hidden="true" data-tier={tier} style={{ '--swatch-bg': color, '--swatch-ink': halo }}>
      <line x1="1.5" y1="2" x2="16.5" y2="2" class="mini-line-halo" stroke-width={stroke.halo} stroke-opacity={opacity.halo} />
      <line x1="1.5" y1="2" x2="16.5" y2="2" stroke-width={stroke.width} stroke-opacity={tier === 'overcast' ? opacity.overcast : 1}
        stroke-dasharray={stroke.dash.map(d => +(d * stroke.width).toFixed(3)).join(' ')} />
    </svg>
  );
}

function precipLegendMeta(build: PinnedBuild | null, frameId: string | null) {
  const f = build?.manifest.frames.find(x => x.id === frameId), w = build && f ? precipWindowHours(build, f) : null;
  if (w == null) return { label: 'Precip', windowH: null };
  if (!w) return { label: 'Precip · instant', windowH: 0, windowTag: 'instant' };
  const h = `${Math.round(w * 10) / 10}`, out = w > 1 && !renderedFrames(build!.manifest).some(x => x.id === f!.id);
  return { label: `Precip · ${h}h${out ? ' outlook' : ''} mean`, windowH: w, windowTag: `${h}h${out ? '-outlook' : ''}` };
}

/** The layer key (Field ramp, opacity, notes, overlays), or one overlay's key when `overlay` is set. */
export function LayerKey({ store, commands, overlay, note }: { store: PreviewStore; commands: PreviewCommands; overlay?: 'clouds' | 'rain'; note?: string | null }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, notices = store.view.notices.value;
  const displayed = store.view.overlay.value.displayed, ridgeOn = intent.ridge && !overlay, xcOn = Boolean(intent.xcDistance && !overlay), customOn = ridgeOn || xcOn;
  const customKind: 'ridge' | 'xc' | null = ridgeOn ? 'ridge' : xcOn ? 'xc' : null;
  const { units, ridgeHatches, xcShape, xcWindow, xcPolar, xcHatches, theme, satelliteActive } = intent;
  const [custom, setCustom] = useState<{
    kind: 'ridge' | 'xc';
    model: LegendModel;
    Ctrl?: ComponentType<{ readonly intent: PreviewIntent; readonly commands: PreviewCommands }>;
    note?: string;
  } | null>(null);
  useEffect(() => {
    if (!customKind) { setCustom(null); return; }
    let live = true;
    void (customKind === 'ridge'
      ? import('../ridge/ridge-key').then(m => ({ kind: 'ridge' as const, model: m.ridgeLegend(units, ridgeHatches) }))
      : import('../xc/xc-install').then(m => ({
        kind: 'xc' as const,
        ...m.xcKey({ units, xcShape, xcWindow, xcPolar, xcHatches, theme, satelliteActive }, notices.xcFailed)
      }))
    ).then(res => live && setCustom(res), () => {});
    return () => { live = false; };
  }, [customKind, units, ridgeHatches, xcShape, xcWindow, xcPolar, xcHatches, theme, satelliteActive, notices.xcFailed]);
  const activeCustom = custom?.kind === customKind ? custom : null;
  const build = displayed?.build ?? (overlay ? forecast.build : null), frame = displayed?.frame ?? forecast.selectedFrame;
  const layer = customOn ? null : displayed?.layer ?? null;
  const isobarStep = isobarSteps(Boolean(notices.isobarsFar));
  const notes = fieldNotes(intent, forecast.build, fixture, forecast.resolving), cloudNote = displayed?.layer === 'surface-lcl-msl' && intent.liftVisible ? notices.cloudNote : '';
  const fieldNote = ridgeOn ? ridgeStatus(store) ?? '' : xcOn ? activeCustom?.note ?? '' : overlay ? note ?? '' : notes.field || cloudNote;
  const lineNote = overlay || customOn ? null : linesNote(intent, notes, displayed);
  // Offered over another Field only; Convergence draws the same layer again, as Terrain and wave says.
  const showConv = !customOn && notes.linesBlocked && fieldOf(intent.requestedLayer) !== 'bl-convergence';
  const mapTheme = effectiveMapTheme(intent.theme, intent.satelliteActive);
  const model = customOn ? activeCustom?.model ?? null : overlay ? null : cachedLegendModel(build, layer, intent.units, mapTheme, intent.ascentOnly, intent.convergenceLinesVisible && !intent.peeking);
  const disabled = controlsDisabled(forecast), cloudTheme = themeOption(mapTheme), cloudStops = cloudTheme.cloudLegend, contours = cloudTheme.cloudContours;
  const b = cloudTheme.basemap, contourOpacity = cloudContourOpacity(cloudTheme.cloudStyle), rainStops = cloudTheme.rainLegend;
  const precip = precipLegendMeta(build, frame);
  // Products that can mark model lightning key both storm symbols, larger.
  const lightning = build !== null && LIGHTNING_MODELS.includes(build.manifest.model);

  return (
    <div class="key-body">
      {xcOn && activeCustom?.Ctrl ? <activeCustom.Ctrl intent={intent} commands={commands} /> : null}
      {!overlay ? (
        <div class="key-rows">
          {ridgeOn ? null : <label class="opacity-label key-row" aria-label="Layer opacity">
            <span class="key-row-title">Opacity</span>
            <input
              id="opacity" class="opacity"
              aria-label="Layer opacity"
              type="range" min="0" max="1" step="0.05"
              value={intent.opacity}
              disabled={disabled}
              onPointerDown={commands.beginOpacityGesture}
              onInput={event => commands.setOpacity(+event.currentTarget.value)}
              onChange={commands.resetOpacityGesture}
            />
            <span class="opacity-readout">{`${Math.round(intent.opacity * 100)}%`}</span>
          </label>}
          {model ? (
            <div class="key-scale">
              <ScaleStops model={model} layer={layer} />
            </div>
          ) : null}
          {/* Ascent only belongs to the up/down field, the only layer that draws sink. */}
          {model?.ascentOnly !== undefined ? (
            <div id="ascent-only" class="key-row">
              <input type="checkbox" aria-label="Ascent only" checked={intent.ascentOnly} disabled={disabled} onChange={event => commands.setAscentOnly(event.currentTarget.checked)} />
              <TermTip term="ascent-only">Ascent only</TermTip>
            </div>
          ) : null}
        </div>
      ) : null}
      {fieldNote ? <p id="legend-field-note">{fieldNote}</p> : null}
      {model ? ([['reference', model.reference], ['note', model.note], ['no-lift', model.noLift], ['cutoff', model.cutoff]] as const)
        .map(([id, text]) => text ? <p key={id} id={`legend-${id}`}>{text}</p> : null) : null}
      {lineNote ? (
        <div id="legend-convergence-lines" class="mini-scale-block">
          <div class="mini-scale-label"><TermTip term="convergence">Convergence lines</TermTip><span class="exp-badge">Experimental</span></div>
          <p>{lineNote}</p>
          {showConv ? <button id="show-convergence-field" type="button" class="key-action" disabled={disabled} onClick={() => commands.selectLayer('bl-convergence')}>Show Convergence</button> : null}
        </div>
      ) : null}
      {(overlay ? overlay === 'clouds' : intent.cloudsVisible && !cloudsPrecluded(intent)) ? (
        <div class="mini-scale-block">
          {/* The shading and the lines answer different questions: say which is which. The shading is cloud, not
              low cloud: a model's low layer misses decks on high ground (ICON's ends at 800 hPa). */}
          <p class="mini-scale-label">Cloud{notices.skyStatus.coarseClouds ? ' · coarse' : ''}</p>
          <div class="mini-scale-row">
            {/* A ramp without numbers: only the lines carry cover percentages. */}
            <span class="mini-chip" role="img" aria-label="Less to more cloud">
              {cloudStops.map(stop => <i key={stop.label} style={{ '--swatch-bg': stop.color }} />)}
            </span>
          </div>
          <div class="mini-scale-label"><TermTip term="bkn-ovc">Total cover</TermTip></div>
          <div class="mini-scale-row">
            {([['broken', contours.brokenColor, 'BKN'], ['overcast', contours.overcastColor, 'OVC']] as const).map(([tier, color, code]) => (
              <span key={tier} class="mini-chip"><ContourChip tier={tier} color={color} halo={contours.haloColor} opacity={contourOpacity} />{SKY_COVER_TIERS[tier]}% {code}</span>
            ))}
          </div>
        </div>
      ) : null}
      {(overlay ? overlay === 'rain' : intent.rainVisible) ? (
        <div class="mini-scale-block" data-precip-window={precip.windowTag}>
          <div class="mini-scale-label"><TermTip term="precip-window">{precip.label}</TermTip></div>
          <div class="mini-scale-row">
            {rainStops.map(stop => {
              let label = stop.label;
              if (label === '8+ mm/h') {
                const amt = (mm: number) => intent.units.system === 'imperial' ? `${formatPrecipitation(mm, intent.units)}+ in` : `${mm}+ mm`;
                label = `${amt(8)}/h` + (precip.windowH && precip.windowH > 1 ? ` (${amt(8 * precip.windowH)} / ${precip.windowH}h)` : '');
              }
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
      {!overlay && intent.isobarsVisible ? (
        <div id="legend-isobars" class="key-note"><strong><TermTip term="isobars">Isobars</TermTip>:</strong> {isobarStep.minor} hPa, bold {isobarStep.major}</div>
      ) : null}
      {!overlay && AIRSPACE_TAG !== '' && intent.airspaceVisible ? (
        <div class="mini-scale-block">
          <p class="mini-scale-label">Airspace</p>
          <div class="mini-scale-row">
            {([['Controlled', b.airspaceControl], ['No-go', b.airspaceNoGo], ['Caution', b.airspaceCaution, '4 3']] as const).map(([l, c, d]) => (
              <span key={l} class="mini-chip">
                <svg class="mini-line" viewBox="0 0 18 4" aria-hidden="true" style={{ '--swatch-bg': c }}><line x1="1.5" y1="2" x2="16.5" y2="2" stroke-width="2" stroke-dasharray={d} /></svg>
                {l}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {!overlay ? (
        <div id="legend-launches" class="mini-scale-block">
        <p class="mini-scale-label">Launches</p>
        <div class="mini-scale-row">
          {([
            ['Wind on', LAUNCH_GREEN, b.textHalo, 1.5],
            ['Check', b.textHalo, LAUNCH_GREEN, 2],
            ['Plain', b.siteMarker, b.textHalo, 1.5],
            ['Wind off', b.siteMarker, b.textHalo, 1.5, 0.4],
            ['Hazard'],
            ['Unchecked', 'none', UNKNOWN_RING, 1.6, undefined, '3 1.6']
          ] as const).map(([label, fill, stroke, w, opacity, dash]) => (
            <span key={label} class="mini-chip">
              <svg class="mini-site" viewBox="0 0 14 14" aria-hidden="true">
                {fill ? <circle cx="7" cy="7" r="4.5" fill={fill} stroke={stroke} stroke-width={w} opacity={opacity} stroke-dasharray={dash} />
                  : ([['none', '#fff', 2.4], [HAZARD_RED, HAZARD_RIM, 1.2]] as const).map(([f, s, sw], i) => (
                    <polygon key={i} points="7,1.5 12.5,11.5 1.5,11.5" fill={f} stroke={s} stroke-width={sw} stroke-linejoin="round" />
                  ))}
              </svg>
              {label}
            </span>
          ))}
        </div>
      </div>
      ) : null}
    </div>
  );
}

let legendCache: readonly [readonly unknown[], LegendModel | null] | undefined;

function cachedLegendModel(build: PinnedBuild | null, layer: LayerId | null, units: DisplayUnits, theme: MapTheme, ascentOnly: boolean, linesVisible: boolean): LegendModel | null {
  if (!build || !layer) return null;
  const key = [build, layer, units, theme, ascentOnly, linesVisible];
  if (!legendCache || !key.every((v, i) => legendCache![0][i] === v)) legendCache = [key, legendModel(build, layer, units, theme, ascentOnly, linesVisible)];
  return legendCache[1];
}
