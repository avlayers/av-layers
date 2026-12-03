import { useEffect, useRef, useState } from 'preact/hooks';
import type { LayerId } from '@av/contracts/layers';
import type { PinnedBuild, UnitSystem } from '@av/client';
import { fieldButton, weatherChannel, type WeatherChannelKey } from '../../layers/channels';
import { liftLayerFor, type AltitudeReference } from '../../layers/registry';
import { THEME_OPTIONS, type MapTheme } from '../../themes/registry';
import type { LayerOption } from '../forecast/forecast-model';
import { compactWindHeight, type WindHeight, type WindStatus, type WindStyle } from '../wind/wind-model';
import { spectrumGradientCss } from './bottom-dock-model';
import { legendModel } from './legend-model';
import { ALL_MOTION_LAYER, ALL_MOTION_OFF, ASCENT_OFF, NO_ALL_MOTION, NO_WIND, ROW_FIELDS, rowField } from './field-overlays';
import { WIND_ENCODING_OPTIONS } from './topbar-model';
import { Glyph, type GlyphId } from '../../ui/glyphs';

type Field = 'lift' | LayerId;
/** A press this long on a Field shows what it is instead of choosing it. */
const PRESS_MS = 400;

interface FieldRowProps {
  readonly build: PinnedBuild | null;
  readonly options: readonly LayerOption[];
  /** The Field the pilot chose; it stays chosen where this view's model lacks it. */
  readonly selected: Field;
  /** Why the chosen Field is not drawn here ("Not in GFS; showing Lift"), or empty. */
  readonly elsewhere: string;
  readonly theme: MapTheme;
  readonly units: UnitSystem;
  readonly reference: AltitudeReference;
  readonly disabled: boolean;
  readonly windSupported: boolean;
  readonly convergenceSupported: boolean;
  /** Why convergence lines cannot draw on this build. */
  readonly linesBlocked?: string;
  readonly windVisible: boolean;
  readonly windStyle: WindStyle;
  readonly windPaused: boolean;
  readonly cloudsVisible: boolean;
  readonly rainVisible: boolean;
  readonly isobarsVisible: boolean;
  readonly convergenceLinesVisible: boolean;
  readonly ascentOnly: boolean;
  readonly peeking: boolean;
  readonly channelStatus: Partial<Record<WeatherChannelKey, WindStatus>>;
  readonly onPrepare: (field: Field) => void;
  readonly onSelect: (field: Field) => void;
  /** A control that does nothing was pressed: says why. */
  readonly onHint: (text: string) => void;
  readonly onToggle: (channel: WeatherChannelKey) => void;
  readonly onPrepareChannel: (channel: WeatherChannelKey) => void;
  readonly onAscentOnly: (on: boolean) => void;
  readonly onWindStyle: (style: WindStyle) => void;
  readonly onWindPaused: (paused: boolean) => void;
  readonly onTheme: (theme: MapTheme) => void;
  readonly onUnits: (units: UnitSystem) => void;
}

/**
 * One row: the Field (Lift, Climb, Convergence, Stars as glyphs; one draws at a time), the wind, cloud and rain toggles,
 * and ⋯ for the rest. A Field or overlay the model in view lacks stays chosen, marked, and draws where a model has it.
 */
export function FieldRow(props: FieldRowProps) {
  const [inspected, setInspected] = useState<Field | null>(null);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; field: Field; shown: boolean } | null>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearLeave = () => { if (leave.current !== null) clearTimeout(leave.current); leave.current = null; };
  useEffect(() => () => { clearLeave(); if (press.current) clearTimeout(press.current.timer); }, []);
  useEffect(() => {
    if (inspected === null) return;
    const close = (event: Event) => { if (event.type === 'pointerdown' && (event.target as Element | null)?.closest?.('#layer-picker')) return; setInspected(null); };
    // Escape closes only the card: it goes first, so the point card stays open.
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setInspected(null); } };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', onKey, true); };
  }, [inspected]);

  const available = (field: Field) => props.options.some(option => option.id === field);
  const card = inspected ? fieldButton(inspected) : null;
  const shownField = rowField(props.selected === 'lift' ? null : props.selected), allMotion = props.selected === ALL_MOTION_LAYER;
  const ascentReason = shownField === 'bl-convergence' ? null : ASCENT_OFF;
  const allMotionReason = shownField === 'bl-convergence' ? null : ALL_MOTION_OFF;
  const linesHere = !props.convergenceSupported ? 'No lines on this model' : props.linesBlocked ?? null;

  const toggle = (key: 'wind' | 'clouds' | 'rain', on: boolean) => {
    const channel = weatherChannel(key), blocked = key === 'wind' && !props.windSupported ? NO_WIND : null;
    const shown = on && !props.peeking && !blocked && !props.disabled, state = shown ? props.channelStatus[key] : undefined;
    return (
      <button
        key={key} id={channel.id} type="button"
        class={`row-toggle glass${shown ? ' is-on' : ''}${state === 'loading' ? ' is-loading' : ''}${blocked ? ' is-blocked' : ''}`}
        aria-pressed={shown} aria-disabled={blocked ? 'true' : undefined} aria-busy={state === 'loading' || undefined}
        aria-label={`${channel.title}${blocked ? `: ${blocked}` : ''}`} title={blocked ?? `${channel.title} (${channel.shortcut})`}
        aria-keyshortcuts={channel.shortcut} disabled={props.disabled}
        onPointerEnter={event => { if (event.pointerType !== 'touch' && !on) props.onPrepareChannel(key); }}
        onClick={() => { if (blocked) props.onHint(blocked); else props.onToggle(key); }}
      >
        <Glyph id={(key === 'wind' ? channel.styleGlyphs?.[props.windStyle] : undefined) ?? channel.glyph} width={18} height={18} />
      </button>
    );
  };
  // `reason` refuses the switch; `elsewhere` lets it switch and says, while on, why nothing draws in this view.
  const switchRow = (id: string, label: string, glyph: GlyphId, on: boolean, reason: string | null, act: () => void, elsewhere: string | null = null) => (
    <button id={id} type="button" role="switch" class="more-row" aria-checked={on && !reason} aria-disabled={reason ? 'true' : undefined}
      title={reason ?? (on && elsewhere ? elsewhere : undefined)} aria-description={on && elsewhere ? elsewhere : undefined}
      onClick={() => { if (reason) props.onHint(reason); else act(); }}>
      <Glyph id={glyph} width={18} height={18} /><span class="more-row-label">{label}</span>
      {on && elsewhere ? <span class="more-row-note" aria-hidden="true">Not here</span> : null}
      <span class="more-switch" aria-hidden="true" />
    </button>
  );

  return (
    <div id="field-row" role="group" aria-label="Forecast field and overlays">
      <div id="layer-picker" class="glass" role="group" aria-label="Forecast field">
        {ROW_FIELDS.map(field => {
          const has = available(field), selected = field === shownField, away = selected && !has;
          const legend = has && props.build ? legendModel(props.build, field === 'lift' ? liftLayerFor(props.reference) : field, props.units, props.theme) : null;
          const record = fieldButton(field);
          return (
            <button
              key={field} type="button" data-field={field}
              class={`layer-button${selected ? ' is-selected' : ''}${has ? '' : ' is-elsewhere'}`}
              aria-pressed={selected} aria-label={record.title}
              aria-description={away ? props.elsewhere : undefined}
              aria-keyshortcuts={field === 'star-rating' ? 'K' : record.shortcut} disabled={props.disabled}
              onPointerEnter={event => { if (event.pointerType === 'touch') return; clearLeave(); if (has) props.onPrepare(field); setInspected(field); }}
              onPointerLeave={event => { if (event.pointerType !== 'touch') { clearLeave(); leave.current = setTimeout(() => setInspected(null), 150); } }}
              onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setInspected(field); }}
              onBlur={() => setInspected(null)}
              onPointerDown={event => {
                if (props.disabled || event.pointerType !== 'touch') return;
                if (has) props.onPrepare(field);
                const held = { field, shown: false, timer: setTimeout(() => { held.shown = true; setInspected(field); }, PRESS_MS) };
                press.current = held;
              }}
              onPointerUp={() => { if (press.current) clearTimeout(press.current.timer); }}
              onPointerCancel={() => { if (press.current) clearTimeout(press.current.timer); press.current = null; }}
              onClick={() => {
                // A long press showed what the Field is; it does not choose it.
                const held = press.current; press.current = null;
                if (held?.shown && held.field === field) return;
                // The chosen Field stays as it is: Convergence keeps its Terrain and wave switch.
                if (selected) return;
                props.onSelect(field);
              }}
            >
              {field === 'star-rating' ? <Glyph id="star" class="star-glyph" width={20} height={20} /> : record.glyph && <Glyph id={record.glyph} width={20} height={20} />}
              {legend ? <span class="field-ramp" style={{ background: spectrumGradientCss(legend.stops) }} aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>
      {toggle('wind', props.windVisible)}
      {toggle('clouds', props.cloudsVisible)}
      {toggle('rain', props.rainVisible)}
      <details id="more-menu">
        <summary class="row-toggle glass row-more" aria-label="More overlays and settings" title="More">
          <Glyph id="more" width={18} height={4} />
        </summary>
        <div class="more-pop glass" role="group" aria-label="More overlays and settings">
          {switchRow('toggle-isobars', weatherChannel('isobars').shortLabel, weatherChannel('isobars').glyph, props.isobarsVisible, null, () => props.onToggle('isobars'))}
          {switchRow('toggle-convergence-lines', weatherChannel('convergenceLines').shortLabel, weatherChannel('convergenceLines').glyph, props.convergenceLinesVisible, null, () => props.onToggle('convergenceLines'), linesHere)}
          {switchRow('toggle-all-motion', 'Terrain and wave', 'terrain-wave', allMotion, allMotionReason, () => props.onSelect(allMotion ? 'bl-convergence' : ALL_MOTION_LAYER), available(ALL_MOTION_LAYER) ? null : NO_ALL_MOTION)}
          {switchRow('toggle-ascent', 'Ascent only', 'ascent', props.ascentOnly, ascentReason, () => props.onAscentOnly(!props.ascentOnly))}
          <div class="more-row" role="group" aria-label="Wind style">
            <span class="more-row-label">Wind</span>
            <span class="more-choices">
              {WIND_ENCODING_OPTIONS.map(option => (
                <button key={option.id} type="button" aria-pressed={props.windStyle === option.id} title={option.summary} onClick={() => props.onWindStyle(option.id)}>{option.label}</button>
              ))}
            </span>
            <button type="button" class="more-pause" aria-pressed={props.windPaused} aria-label={props.windPaused ? 'Play wind' : 'Pause wind'}
              disabled={!props.windVisible || props.windStyle === 'barbs'} onClick={() => props.onWindPaused(!props.windPaused)}>
              {props.windPaused
                ? <Glyph id="play" width={10} height={12} />
                : <Glyph id="pause-bars" width={10} height={12} />}
            </button>
          </div>
          <div class="more-row more-themes" role="group" aria-label="Theme ([ and ])">
            <span class="more-row-label">Theme</span>
            <span class="more-swatches">
              {THEME_OPTIONS.map(option => (
                <button key={option.id} id={`theme-${option.id}`} type="button" class="more-swatch" aria-pressed={option.id === props.theme} aria-label={option.label} title={option.label}
                  style={{ background: option.swatch }} onClick={() => props.onTheme(option.id)} />
              ))}
            </span>
          </div>
          <div class="more-row" role="group" aria-label="Units">
            <span class="more-row-label">Units</span>
            <span class="more-choices">
              <button id="units-metric" type="button" aria-pressed={props.units === 'metric'} onClick={() => props.onUnits('metric')}>km</button>
              <button id="units-imperial" type="button" aria-pressed={props.units === 'imperial'} onClick={() => props.onUnits('imperial')}>mi</button>
            </span>
          </div>
        </div>
      </details>
      {card && inspected ? (
        <div class="topbar-hover-card glass field-row-card" role="status" aria-live="polite">
          <div class="hover-card-head">
            <span class="hover-card-title">{card.title}</span>
            {inspected === 'star-rating' ? <kbd class="hover-card-kbd">K</kbd> : card.shortcut ? <kbd class="hover-card-kbd">{card.shortcut}</kbd> : null}
          </div>
          <p class="hover-card-detail">{card.detail(props.theme)}</p>
          {inspected === shownField && !available(inspected) && props.elsewhere ? <p class="hover-card-detail hover-card-blocked">{props.elsewhere}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Hold to peek at bare terrain while held; a tap or click keeps it until the next. */
export function PeekButton({ peeking, disabled, onPeek }: { peeking: boolean; disabled: boolean; onPeek: (on: boolean) => void }) {
  const down = useRef<{ at: number; was: boolean } | null>(null), handled = useRef(false);
  return (
    <button
      id="peek-toggle" type="button" class={`rail-button glass${peeking ? ' is-on' : ''}`}
      aria-label={peeking ? 'Restore weather overlays' : 'Peek at bare terrain'} title="Peek at bare terrain (P, or hold Space)"
      aria-pressed={peeking} aria-keyshortcuts="P" disabled={disabled}
      onPointerDown={event => {
        if (disabled || event.button !== 0) return;
        handled.current = true;
        down.current = { at: performance.now(), was: peeking };
        if (!peeking) onPeek(true);
      }}
      onPointerUp={() => {
        const start = down.current;
        down.current = null;
        if (!start) return;
        // Held: back when let go. Tapped: stays, and the next tap ends it.
        if (start.was || performance.now() - start.at >= 190) onPeek(false);
      }}
      onPointerCancel={() => { if (down.current && !down.current.was) onPeek(false); down.current = null; }}
      onClick={() => { if (handled.current) { handled.current = false; return; } onPeek(!peeking); }}
    >
      <Glyph id="peek" width={20} height={20} />
    </button>
  );
}

/** The wind height in use as a chip; it opens the height slider, which drops down beneath it over the map. */
export function WindChip({ height, units, active, supported, onHint }: { height: WindHeight; units: UnitSystem; active: boolean; supported: boolean; onHint: (text: string) => void }) {
  const label = compactWindHeight(height, units);
  // Without wind the chip keeps its place, dimmed, and says why instead of opening.
  return (
    <details id="wind-height" class={active && supported ? undefined : 'is-dimmed'}>
      <summary class="rail-button glass wind-chip" aria-label={`Wind height: ${height === 'surface' ? 'ground' : height === 'lift' ? 'top of lift' : `${label} ${units === 'imperial' ? 'ft' : 'm'} AGL`}${supported ? '' : `: ${NO_WIND}`}`}
        aria-disabled={supported ? undefined : 'true'} title={supported ? 'Wind height' : NO_WIND}
        onClick={event => { if (!supported) { event.preventDefault(); onHint(NO_WIND); } }}>
        <Glyph id="wind-mini" width={17} height={13} stroke-width="1.5" stroke-linejoin={undefined} />
        {height === 'surface'
          ? <Glyph id="terrain" class="wind-chip-ground" width={16} height={9} />
          : <span class="wind-chip-height">{label}</span>}
      </summary>
      <div class="wind-pop"><div id="wind-controls" /></div>
    </details>
  );
}
