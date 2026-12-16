import { useEffect, useRef, useState } from 'preact/hooks';
import type { LayerId } from '@av/contracts/layers';
import type { UnitSystem } from '@av/client';
import { fieldButton, WEATHER_CHANNELS, type WeatherChannelKey } from '../../layers/channels';
import { liftLayerFor } from '../../layers/registry';
import { THEME_OPTIONS } from '../../themes/registry';
import { CHART_THEMES } from '../../themes/windgram';
import { controlsDisabled, validatedCustomLayer } from '../forecast/forecast-model';
import type { PreviewCommands } from '../../app/preview-commands';
import { register } from '../../app/dismiss-stack';
import { packsFailed, packsHeld, packsOpen, packsProgress } from '../../app/pack-wiring';
import { packsSupported } from '../packs/pack-flag';
import { fixture } from '../../app/services';
import type { PreviewStore } from '../../stores/app-store';
import { compactWindHeight, windStopLabel, type WindHeight, type WindStatus } from '../wind/wind-model';
import { spectrumGradientCss } from './bottom-dock-model';
import { fieldNotes, legendModel } from './legend-model';
import { ALL_MOTION_LAYER, CLOUD_BASE_LINES, convergenceLayer, fieldOf, FIELDS, NO_ALL_MOTION, NO_LINES, NO_WIND, ROW_FIELDS } from './field-overlays';
import { WIND_ENCODING_OPTIONS } from './topbar-model';
import { Glyph, type GlyphId } from '../../ui/glyphs';
import { AIRSPACE_TAG } from '../airspace/airspace-release';

type Choice = 'lift' | LayerId;
/** The expert Fields, chosen from ⋯. */
const EXPERT_FIELDS = FIELDS.filter(field => !(ROW_FIELDS as readonly string[]).includes(field)) as LayerId[];
/** A press this long on a Field, or a tap on the chosen one, shows what it is instead of choosing it. */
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
  const chosen: Choice = intent.requestedLayer ?? 'lift';
  const [inspected, setInspected] = useState<Choice | null>(null);
  const [About, setAbout] = useState<typeof import('./about').About | null>(null);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; field: Choice; shown: boolean } | null>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearLeave = () => { if (leave.current !== null) clearTimeout(leave.current); leave.current = null; };
  useEffect(() => () => { clearLeave(); if (press.current) clearTimeout(press.current.timer); }, []);
  const picker = useRef<HTMLDivElement>(null);
  // On the stack, Escape closes the card first and a press outside the Fields closes it.
  useEffect(() => inspected === null || !picker.current ? undefined : register(picker.current, () => setInspected(null)), [inspected]);

  const available = (field: Choice) => forecast.layers.some(option => option.id === field);
  // Convergence draws as the Terrain and wave switch says, where the build has that layer: its button shows the drawn layer's key and help.
  const drawsAs = (field: Choice): Choice => field !== 'lift' && fieldOf(field) === 'bl-convergence' ? validatedCustomLayer(forecast.build, convergenceLayer(intent.terrainWave)) ?? field : field;
  const card = inspected ? fieldButton(inspected) : null;
  const detail = inspected && fieldButton(drawsAs(inspected)).detail(forecast.build);
  const shownField = fieldOf(chosen === 'lift' ? null : chosen);
  const linesHere = shownField === 'surface-lcl-msl' ? CLOUD_BASE_LINES : !notes.convergence ? NO_LINES : notes.linesBlocked ?? null;
  const ramp = (field: LayerId) => {
    const legend = available(field) && forecast.build ? legendModel(forecast.build, field, intent.units, intent.theme) : null;
    return legend ? spectrumGradientCss(legend.stops) : null;
  };
  // An expert Field, chosen from ⋯: no row Field is pressed, and ⋯ carries its ramp.
  const expert = EXPERT_FIELDS.find(field => field === shownField) ?? null, expertRamp = expert && ramp(expert);

  const toggle = (key: 'wind' | 'clouds' | 'rain', on: boolean) => {
    const channel = WEATHER_CHANNELS[key], blocked = key === 'wind' && !wind.supported ? NO_WIND : null;
    const shown = on && !intent.peeking && !blocked && !disabled, state = shown ? channelStatus[key] : undefined;
    // Clouds or rain chosen without data for this hour or view: hatched like a Field the model lacks, so an empty map
    // doesn't read as clear sky. Wind starts unavailable until its layer loads, and says so on its own.
    const away = key !== 'wind' && state === 'unavailable' ? `${channel.title} unavailable here` : null;
    return (
      <button
        key={key} id={channel.id} type="button"
        class="row-toggle glass" data-elsewhere={away ? '' : undefined}
        aria-pressed={shown} aria-disabled={blocked ? 'true' : undefined} aria-busy={state === 'loading' || undefined}
        aria-label={`${channel.title}${blocked ? `: ${blocked}` : ''}`} aria-description={away ?? undefined}
        title={blocked ?? (away ? `${away} (${channel.shortcut})` : `${channel.title} (${channel.shortcut})`)}
        aria-keyshortcuts={channel.shortcut} disabled={disabled}
        onPointerEnter={event => { if (event.pointerType !== 'touch' && !on) commands.prepareWeatherChannel(key); }}
        onClick={() => { if (blocked) commands.hint(blocked); else commands.toggleWeatherLayer(key); }}
      >
        <Glyph id={(key === 'wind' ? channel.styleGlyphs?.[intent.windStyle] : undefined) ?? channel.glyph} width={18} height={18} />
      </button>
    );
  };
  // Every switch shows its own state and always switches; `idle` dims the row and says why it draws nothing in this view.
  const switchRow = (id: string, label: string, glyph: GlyphId, on: boolean, idle: string | null, act: () => void) => (
    <button id={id} type="button" role="switch" class="more-row" aria-checked={on} data-idle={idle ? '' : undefined}
      title={idle ?? undefined} aria-description={idle ?? undefined} onClick={act}>
      <Glyph id={glyph} width={18} height={18} /><span class="more-row-label">{label}</span>
      <span class="switch" aria-hidden="true" />
    </button>
  );

  // Downloads: running shows its percent, stopped short a retry mark (also on ⋯), held whole a tick.
  const progress = packsProgress.value, failed = packsFailed.value, held = packsHeld.value && progress === null;

  return (
    <div id="field-row" class="field-row" role="group" aria-label="Forecast field and overlays">
      <div id="layer-picker" ref={picker} class="layer-picker glass" role="group" aria-label="Forecast field">
        {ROW_FIELDS.map(field => {
          const has = available(field), selected = field === shownField, away = selected && !has;
          const legend = has && forecast.build ? legendModel(forecast.build, field === 'lift' ? liftLayerFor(intent.reference) : drawsAs(field) as LayerId, intent.units, intent.theme) : null;
          const record = fieldButton(field);
          return (
            <button
              key={field} type="button" data-field={field}
              class="layer-button" data-elsewhere={has ? undefined : ''}
              aria-pressed={selected} aria-label={record.title}
              aria-description={away ? notes.field : undefined}
              aria-keyshortcuts={record.shortcut} disabled={disabled}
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
                // A long press showed what the Field is; it does not choose it. A tap on the chosen Field shows or hides its card.
                const held = press.current; press.current = null;
                if (held?.shown && held.field === field) return;
                if (selected) { if (held) setInspected(open => open === field ? null : field); return; }
                if (held) setInspected(null);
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
        <summary class="row-toggle glass row-more" aria-label={expert ? `More · ${fieldButton(expert).title}` : 'More overlays and settings'} title="More"
          data-elsewhere={expert && !available(expert) ? '' : undefined}>
          <Glyph id="more" width={18} height={4} />
          {expert ? <span class="field-ramp" style={expertRamp ? { '--swatch-bg': expertRamp } : undefined} aria-hidden="true" /> : null}
          {failed && progress === null ? <span class="packs-badge" /> : null}
        </summary>
        <div class="more-pop pop-body" role="group" aria-label="More overlays and settings">
          {EXPERT_FIELDS.map(field => {
            const has = available(field), selected = field === shownField, record = fieldButton(field), fill = ramp(field);
            return (
              <button key={field} type="button" class="more-row more-field" data-field={field} aria-pressed={selected}
                data-elsewhere={has ? undefined : ''} aria-description={selected && !has ? notes.field : undefined}
                title={record.detail(forecast.build)} disabled={disabled}
                onPointerEnter={event => { if (event.pointerType !== 'touch' && has) commands.prepareLayer(field); }}
                onPointerDown={event => { if (event.pointerType === 'touch' && has) commands.prepareLayer(field); }}
                onClick={event => { (event.currentTarget.closest('details') as HTMLDetailsElement).open = false; if (!selected) commands.selectLayer(field); }}>
                <Glyph id={record.glyph!} width={18} height={18} /><span class="more-row-label">{record.title}</span>
                {fill ? <span class="more-field-ramp" style={{ '--swatch-bg': fill }} aria-hidden="true" /> : null}
              </button>
            );
          })}
          <div class="more-divider" role="separator" />
          {AIRSPACE_TAG ? switchRow('toggle-airspace', 'Airspace', 'airspace', intent.airspaceVisible, store.view.notices.value.airspaceFar ? 'Zoom in to see airspace' : intent.airspaceVisible && store.view.notices.value.airspaceFailed ? 'Airspace didn\'t load' : null, () => commands.setAirspace(!intent.airspaceVisible)) : null}
          {switchRow('toggle-isobars', WEATHER_CHANNELS.isobars.shortLabel, WEATHER_CHANNELS.isobars.glyph, intent.isobarsVisible, intent.isobarsVisible && !intent.peeking && channelStatus.isobars === 'unavailable' ? `${WEATHER_CHANNELS.isobars.shortLabel} unavailable here` : null, () => commands.toggleWeatherLayer('isobars'))}
          {switchRow('toggle-convergence-lines', WEATHER_CHANNELS.convergenceLines.shortLabel, WEATHER_CHANNELS.convergenceLines.glyph, intent.convergenceLinesVisible, linesHere, () => commands.toggleWeatherLayer('convergenceLines'))}
          {/* Convergence's own switches show only with it. */}
          {shownField === 'bl-convergence' ? switchRow('toggle-all-motion', 'Terrain and wave', 'terrain-wave', intent.terrainWave, available(ALL_MOTION_LAYER) ? null : NO_ALL_MOTION, () => commands.setTerrainWave(!intent.terrainWave)) : null}
          {shownField === 'bl-convergence' ? switchRow('toggle-ascent', 'Ascent only', 'ascent', intent.ascentOnly, null, () => commands.setAscentOnly(!intent.ascentOnly)) : null}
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
          <div class="more-row more-themes" role="group" aria-label="Chart">
            <span class="more-row-label">Chart</span>
            <span class="more-swatches">
              {CHART_THEMES.map(option => (
                <button key={option.id} id={`chart-${option.id}`} type="button" class="more-swatch" aria-pressed={option.id === intent.windgramTheme} aria-label={option.label} title={option.label}
                  data-ink={option.ink} style={{ '--swatch-bg': option.swatch }} onClick={() => commands.setWindgramTheme(option.id)} />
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
          {packsSupported() ? (
            <button id="packs-button" type="button" class="more-row packs-row" aria-pressed={packsOpen.value}
              data-tone={failed ? 'warn' : undefined} data-held={held ? '' : undefined}
              aria-description={progress !== null ? undefined : failed ? 'A download stopped short' : held ? 'Saved areas are whole' : undefined}
              onClick={event => { (event.currentTarget.closest('details') as HTMLDetailsElement).open = false; commands.togglePacks(); }}>
              <Glyph id="offline" width={18} height={18} /><span class="more-row-label">Offline areas</span>
              {progress !== null ? <span class="packs-row-state">{Math.floor(progress * 100)}%</span>
                : failed ? <span class="packs-row-state"><Glyph id="retry" width={16} height={16} /></span>
                : held ? <span class="packs-row-state"><Glyph id="check" width={16} height={16} /></span> : null}
            </button>
          ) : null}
          <details class="more-about" onToggle={event => {
            const details = event.currentTarget as HTMLDetailsElement;
            if (!details.open) return;
            // Its rows grow below the scrolled ⋯ body: bring them into view once drawn.
            const reveal = () => requestAnimationFrame(() => details.scrollIntoView({ block: 'nearest' }));
            if (About) reveal(); else void import('./about').then(module => { setAbout(() => module.About); reveal(); }, () => {});
          }}>
            <summary class="more-row"><Glyph id="info" width={18} height={18} /><span class="more-row-label">About</span></summary>
            {About ? <About view={() => {
              const { build, selectedFrame } = store.view.forecast.value, point = store.view.point.value;
              return { model: build?.manifest.model ?? null, run: build?.manifest.buildId ?? null, point: point.open ? point.at : null,
                time: build?.manifest.frames.find(frame => frame.id === selectedFrame)?.validTime ?? null };
            }} onClearLocation={commands.clearLocationData} /> : null}
          </details>
        </div>
      </details>
      {card && inspected ? (
        <div class="topbar-hover-card glass field-row-card" role="status" aria-live="polite">
          <div class="hover-card-head">
            <span class="hover-card-title">{card.title}</span>
            {card.shortcut ? <kbd class="hover-card-kbd">{card.shortcut}</kbd> : null}
          </div>
          {detail ? <p class="hover-card-detail">{detail}</p> : null}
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
      id="peek-toggle" type="button" class="rail-button peek-button glass"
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
export function WindChip({ height, reference = 'agl', units, active, supported, onHint }: { height: WindHeight; reference?: 'agl' | 'msl'; units: UnitSystem; active: boolean; supported: boolean; onHint: (text: string) => void }) {
  const label = compactWindHeight(height, units), refLabel = reference.toUpperCase();
  // Without wind the chip keeps its place, dimmed, and says why instead of opening.
  return (
    <details id="wind-height" class="wind-height pop" data-dimmed={active && supported ? undefined : ''}>
      <summary class="rail-button glass wind-chip" aria-label={`Wind height: ${height === 'surface' ? 'ground' : height === 'lift' ? 'top of lift' : `${windStopLabel(height, units)} ${units === 'imperial' ? 'ft' : 'm'} ${refLabel}`}${supported ? '' : `: ${NO_WIND}`}`}
        aria-disabled={supported ? undefined : 'true'} title={supported ? 'Wind height' : NO_WIND}
        onClick={event => { if (!supported) { event.preventDefault(); onHint(NO_WIND); } }}>
        <Glyph id="wind-mini" width={17} height={13} stroke-width="1.5" stroke-linejoin={undefined} />
        {height === 'surface'
          ? <Glyph id="terrain" class="wind-chip-ground" width={16} height={9} />
          : <>
              <span class="wind-chip-height">{label}</span>
              {typeof height === 'number' ? <span class="wind-chip-ref">{refLabel}</span> : null}
            </>}
      </summary>
      <div class="wind-pop"><div id="wind-controls" class="wind-controls-host" /></div>
    </details>
  );
}
