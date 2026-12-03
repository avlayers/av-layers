import { useEffect, useRef, useState } from 'preact/hooks';
import type { LayerId } from '@av/contracts/layers';
import type { UnitSystem } from '@av/client';
import { fieldButton, weatherChannel, type WeatherChannelKey } from '../../layers/channels';
import { liftLayerFor } from '../../layers/registry';
import { THEME_OPTIONS } from '../../themes/registry';
import { controlsDisabled } from '../forecast/forecast-model';
import type { PreviewCommands } from '../../app/preview-commands';
import { fixture } from '../../app/services';
import type { PreviewStore } from '../../stores/app-store';
import { compactWindHeight, type WindHeight, type WindStatus } from '../wind/wind-model';
import { spectrumGradientCss } from './bottom-dock-model';
import { fieldNotes, legendModel } from './legend-model';
import { ALL_MOTION_LAYER, ALL_MOTION_OFF, ASCENT_OFF, NO_ALL_MOTION, NO_WIND, ROW_FIELDS, rowField } from './field-overlays';
import { WIND_ENCODING_OPTIONS } from './topbar-model';
import { Glyph, type GlyphId } from '../../ui/glyphs';

type Field = 'lift' | LayerId;
/** A press this long on a Field shows what it is instead of choosing it. */
const PRESS_MS = 400;

/**
 * One row: the Field (Lift, Climb, Convergence, Stars as glyphs; one draws at a time), the wind, cloud and rain toggles,
 * and ⋯ for the rest. A Field or overlay the model in view lacks stays chosen, marked, and draws where a model has it.
 */
export function FieldRow({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, wind = store.view.wind.value;
  const channelStatus: Partial<Record<WeatherChannelKey, WindStatus>> = { ...store.view.notices.value.skyStatus, wind: wind.status };
  const notes = fieldNotes(intent, forecast.build, fixture), disabled = controlsDisabled(forecast);
  // The Field the pilot chose stays chosen where this view's model lacks it.
  const chosen: Field = intent.requestedLayer ?? 'lift';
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

  const available = (field: Field) => forecast.layers.some(option => option.id === field);
  const card = inspected ? fieldButton(inspected) : null;
  const shownField = rowField(chosen === 'lift' ? null : chosen), allMotion = chosen === ALL_MOTION_LAYER;
  const ascentReason = shownField === 'bl-convergence' ? null : ASCENT_OFF;
  const allMotionReason = shownField === 'bl-convergence' ? null : ALL_MOTION_OFF;
  const linesHere = !notes.convergence ? 'No lines on this model' : notes.linesBlocked ?? null;

  const toggle = (key: 'wind' | 'clouds' | 'rain', on: boolean) => {
    const channel = weatherChannel(key), blocked = key === 'wind' && !wind.supported ? NO_WIND : null;
    const shown = on && !intent.peeking && !blocked && !disabled, state = shown ? channelStatus[key] : undefined;
    return (
      <button
        key={key} id={channel.id} type="button"
        class="row-toggle glass"
        aria-pressed={shown} aria-disabled={blocked ? 'true' : undefined} aria-busy={state === 'loading' || undefined}
        aria-label={`${channel.title}${blocked ? `: ${blocked}` : ''}`} title={blocked ?? `${channel.title} (${channel.shortcut})`}
        aria-keyshortcuts={channel.shortcut} disabled={disabled}
        onPointerEnter={event => { if (event.pointerType !== 'touch' && !on) commands.prepareWeatherChannel(key); }}
        onClick={() => { if (blocked) commands.hint(blocked); else commands.toggleWeatherLayer(key); }}
      >
        <Glyph id={(key === 'wind' ? channel.styleGlyphs?.[intent.windStyle] : undefined) ?? channel.glyph} width={18} height={18} />
      </button>
    );
  };
  // `reason` refuses the switch; `elsewhere` lets it switch and says, while on, why nothing draws in this view.
  const switchRow = (id: string, label: string, glyph: GlyphId, on: boolean, reason: string | null, act: () => void, elsewhere: string | null = null) => (
    <button id={id} type="button" role="switch" class="more-row" aria-checked={on && !reason} aria-disabled={reason ? 'true' : undefined}
      title={reason ?? (on && elsewhere ? elsewhere : undefined)} aria-description={on && elsewhere ? elsewhere : undefined}
      onClick={() => { if (reason) commands.hint(reason); else act(); }}>
      <Glyph id={glyph} width={18} height={18} /><span class="more-row-label">{label}</span>
      {on && elsewhere ? <span class="more-row-note" aria-hidden="true">Not here</span> : null}
      <span class="switch" aria-hidden="true" />
    </button>
  );

  return (
    <div id="field-row" class="field-row" role="group" aria-label="Forecast field and overlays">
      <div id="layer-picker" class="layer-picker glass" role="group" aria-label="Forecast field">
        {ROW_FIELDS.map(field => {
          const has = available(field), selected = field === shownField, away = selected && !has;
          const legend = has && forecast.build ? legendModel(forecast.build, field === 'lift' ? liftLayerFor(intent.reference) : field, intent.units, intent.theme) : null;
          const record = fieldButton(field);
          return (
            <button
              key={field} type="button" data-field={field}
              class="layer-button" data-elsewhere={has ? undefined : ''}
              aria-pressed={selected} aria-label={record.title}
              aria-description={away ? notes.field : undefined}
              aria-keyshortcuts={field === 'star-rating' ? 'K' : record.shortcut} disabled={disabled}
              onPointerEnter={event => { if (event.pointerType === 'touch') return; clearLeave(); if (has) commands.prepareLayer(field); setInspected(field); }}
              onPointerLeave={event => { if (event.pointerType !== 'touch') { clearLeave(); leave.current = setTimeout(() => setInspected(null), 150); } }}
              onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setInspected(field); }}
              onBlur={() => setInspected(null)}
              onPointerDown={event => {
                if (disabled || event.pointerType !== 'touch') return;
                if (has) commands.prepareLayer(field);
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
                commands.selectLayer(field);
              }}
            >
              {field === 'star-rating' ? <Glyph id="star" class="star-glyph" width={20} height={20} /> : record.glyph && <Glyph id={record.glyph} width={20} height={20} />}
              {legend ? <span class="field-ramp" style={{ '--swatch-bg': spectrumGradientCss(legend.stops) }} aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>
      {toggle('wind', intent.windVisible)}
      {toggle('clouds', intent.cloudsVisible)}
      {toggle('rain', intent.rainVisible)}
      <details id="more-menu" class="more-menu pop">
        <summary class="row-toggle glass row-more" aria-label="More overlays and settings" title="More">
          <Glyph id="more" width={18} height={4} />
        </summary>
        <div class="more-pop glass" role="group" aria-label="More overlays and settings">
          {switchRow('toggle-isobars', weatherChannel('isobars').shortLabel, weatherChannel('isobars').glyph, intent.isobarsVisible, null, () => commands.toggleWeatherLayer('isobars'))}
          {switchRow('toggle-convergence-lines', weatherChannel('convergenceLines').shortLabel, weatherChannel('convergenceLines').glyph, intent.convergenceLinesVisible, null, () => commands.toggleWeatherLayer('convergenceLines'), linesHere)}
          {switchRow('toggle-all-motion', 'Terrain and wave', 'terrain-wave', allMotion, allMotionReason, () => commands.selectLayer(allMotion ? 'bl-convergence' : ALL_MOTION_LAYER), available(ALL_MOTION_LAYER) ? null : NO_ALL_MOTION)}
          {switchRow('toggle-ascent', 'Ascent only', 'ascent', intent.ascentOnly, ascentReason, () => commands.setAscentOnly(!intent.ascentOnly))}
          <div class="more-row" role="group" aria-label="Wind style">
            <span class="more-row-label">Wind</span>
            <span class="more-choices">
              {WIND_ENCODING_OPTIONS.map(option => (
                <button key={option.id} type="button" aria-pressed={intent.windStyle === option.id} title={option.summary} onClick={() => commands.setWind({ style: option.id, visible: true, paused: intent.windPaused, height: intent.windHeight })}>{option.label}</button>
              ))}
            </span>
            <button type="button" class="more-pause" aria-pressed={intent.windPaused} aria-label={intent.windPaused ? 'Play wind' : 'Pause wind'}
              disabled={!intent.windVisible || intent.windStyle === 'barbs'} onClick={() => commands.setWind({ style: intent.windStyle, visible: true, paused: !intent.windPaused, height: intent.windHeight })}>
              {intent.windPaused
                ? <Glyph id="play" width={10} height={12} />
                : <Glyph id="pause-bars" width={10} height={12} />}
            </button>
          </div>
          <div class="more-row more-themes" role="group" aria-label="Theme ([ and ])">
            <span class="more-row-label">Theme</span>
            <span class="more-swatches">
              {THEME_OPTIONS.map(option => (
                <button key={option.id} id={`theme-${option.id}`} type="button" class="more-swatch" aria-pressed={option.id === intent.theme} aria-label={option.label} title={option.label}
                  style={{ '--swatch-bg': option.swatch }} onClick={() => commands.setTheme(option.id)} />
              ))}
            </span>
          </div>
          <div class="more-row" role="group" aria-label="Units">
            <span class="more-row-label">Units</span>
            <span class="more-choices">
              <button id="units-metric" type="button" aria-pressed={intent.units === 'metric'} onClick={() => commands.setUnits('metric')}>km</button>
              <button id="units-imperial" type="button" aria-pressed={intent.units === 'imperial'} onClick={() => commands.setUnits('imperial')}>mi</button>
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
          <p class="hover-card-detail">{card.detail(intent.theme)}</p>
          {inspected === shownField && !available(inspected) && notes.field ? <p class="hover-card-detail hover-card-blocked">{notes.field}</p> : null}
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
      id="peek-toggle" type="button" class="rail-button glass"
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
    <details id="wind-height" class="wind-height pop" data-dimmed={active && supported ? undefined : ''}>
      <summary class="rail-button glass wind-chip" aria-label={`Wind height: ${height === 'surface' ? 'ground' : height === 'lift' ? 'top of lift' : `${label} ${units === 'imperial' ? 'ft' : 'm'} AGL`}${supported ? '' : `: ${NO_WIND}`}`}
        aria-disabled={supported ? undefined : 'true'} title={supported ? 'Wind height' : NO_WIND}
        onClick={event => { if (!supported) { event.preventDefault(); onHint(NO_WIND); } }}>
        <Glyph id="wind-mini" width={17} height={13} stroke-width="1.5" stroke-linejoin={undefined} />
        {height === 'surface'
          ? <Glyph id="terrain" class="wind-chip-ground" width={16} height={9} />
          : <span class="wind-chip-height">{label}</span>}
      </summary>
      <div class="wind-pop"><div id="wind-controls" class="wind-controls-host" /></div>
    </details>
  );
}
