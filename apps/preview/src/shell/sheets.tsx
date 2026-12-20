import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { attachSheetDrag } from './sheet-drag';
import { MODAL_CLOSE_PX } from './gesture-tokens';
import type { LayerId } from '@av/contracts/layers';
import { register } from '../app/dismiss-stack';
import { packsFailed, packsHeld, packsOpen, packsProgress } from '../app/pack-wiring';
import type { PreviewCommands } from '../app/preview-commands';
import { fixture } from '../app/services';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import { LayerKey } from '../features/controls/layer-key';
import { RIDGE_BUILD } from '../features/ridge/ridge-release';
import { climbGradient, ridgeStatus } from '../features/ridge/ridge-status';
import { ALL_MOTION_LAYER, CLOUD_BASE_LINES, convergenceLayer, fieldOf, FIELDS, NO_ALL_MOTION, NO_LINES } from '../features/controls/field-overlays';
import { fieldNotes, legendModel, spectrumGradientCss } from '../features/controls/legend-model';
import { WIND_ENCODING_OPTIONS } from '../features/controls/topbar-model';
import { controlsDisabled, validatedCustomLayer } from '../features/forecast/forecast-model';
import { packsSupported } from '../features/packs/pack-flag';
import { fieldButton, WEATHER_CHANNELS } from '../layers/channels';
import { liftLayerFor } from '../layers/registry';
import type { PreviewStore } from '../stores/app-store';
import { THEME_OPTIONS } from '../themes/registry';
import { CHART_THEMES } from '../themes/windgram';
import { Glyph, type GlyphId } from '../ui/glyphs';
import { Help } from './help';
import '../ui/key.css';
import '../features/controls/key.css';
import '../features/controls/sheet-rows.css';
import './sheets.css';

interface Props { readonly store: PreviewStore; readonly commands: PreviewCommands; readonly onClose: () => void }

const TABBABLE = ':is(a[href],button,input:not([type=hidden]),select,textarea,summary,[tabindex]):not(:disabled)';

/**
 * A modal sheet over the foot of the map: Escape, its ✕, or a press outside closes it, Tab cycles inside it,
 * and focus returns to what opened it. On a wide screen it stands on the Clock, over the dock that opened it,
 * or drops beside the right rail (`rail`).
 */
function Sheet({ id, title, rail, clear, onClose, children }: { id: string; title: string; rail?: boolean; clear?: boolean; onClose: () => void; children: ComponentChildren }) {
  const sheet = useRef<HTMLElement>(null), scrim = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sheet.current, opener = document.activeElement as HTMLElement | null;
    if (!el) return;
    el.focus({ preventScroll: true });
    const off = register(el, onClose, true);
    const offDrag = attachSheetDrag(el, {
      handleSelector: '.sh-grip, .sh-sheet-head',
      scrollSelector: '.sh-sheet-body',
      enabled: () => !(rail && window.matchMedia('(min-width: 761px)').matches),
      canStepUp: () => false,
      canStepDown: () => true,
      deepPullPx: MODAL_CLOSE_PX,
      onProgress: p => { if (scrim.current) scrim.current.style.setProperty('--sh-drag-progress', String(p)); },
      onStep: dir => { if (dir === 'down') onClose(); }
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const nodes = [...el.querySelectorAll<HTMLElement>(TABBABLE)].filter(node => {
        if (Number(node.getAttribute('tabindex')) < 0 || node.closest('[hidden],[inert]')) return false;
        const details = node.closest('details:not([open])');
        if (details && node.closest('summary')?.parentElement !== details) return false;
        for (let cur: HTMLElement | null = node; cur && cur !== el; cur = cur.parentElement) {
          const s = getComputedStyle(cur);
          if (s.display === 'none' || (cur === node && s.visibility === 'hidden')) return false;
        }
        return true;
      });
      const active = document.activeElement as HTMLElement | null, first = nodes[0], last = nodes[nodes.length - 1];
      if (!nodes.length || active === (event.shiftKey ? first : last) || active === el || !el.contains(active)) {
        event.preventDefault();
        ((event.shiftKey ? last : first) ?? el).focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', onKeyDown);
    // Focus returns to the opener unless what the sheet started (Offline areas) has taken it.
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      offDrag();
      off();
      const active = document.activeElement;
      if (opener?.isConnected && (!active || active === document.body || el.contains(active))) opener.focus({ preventScroll: true });
    };
  }, [onClose, rail]);
  return (
    <>
      <div ref={scrim} class="sh-scrim" data-clear={clear ? '' : undefined} aria-hidden="true" onClick={onClose} />
      <section ref={sheet} id={id} class="sh-sheet" data-rail={rail ? '' : undefined} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <button type="button" class="sh-grip" tabIndex={-1} aria-hidden="true" onClick={onClose}><i aria-hidden="true" /></button>
        <header class="sh-sheet-head">
          <h2>{title}</h2>
          <button type="button" class="sh-sheet-close" aria-label="Close" onClick={onClose}><Glyph id="close" width={13} height={13} /></button>
        </header>
        <div class="sh-sheet-body">{children}</div>
      </section>
    </>
  );
}

/** A switch row. One that would draw nothing here says why when it is turned on (`say`). */
const switchRow = (id: string, label: string, glyph: GlyphId | null, on: boolean, idle: string | null, act: () => void, say?: (text: string) => void) => (
  <button id={id} type="button" role="switch" class="more-row" aria-checked={on} data-idle={idle ? '' : undefined} title={idle ?? undefined} aria-description={idle ?? undefined} onClick={() => { if (idle && !on) say?.(idle); act(); }}>
    {glyph ? <Glyph id={glyph} width={20} height={20} /> : null}<span class="more-row-label">{label}</span><span class="switch" aria-hidden="true" />
  </button>
);

/** What draws over the map beside the Field: the expert Fields, the line overlays and the wind's drawing style. */
export function LayersSheet({ store, commands, onClose, onKey }: Props & { readonly onKey: () => void }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, notices = store.view.notices.value;
  const notes = fieldNotes(intent, forecast.build, fixture), disabled = controlsDisabled(forecast);
  const shown = fieldOf(intent.requestedLayer ?? null), available = (field: LayerId | 'lift') => forecast.layers.some(option => option.id === field);
  const linesHere = shown === 'surface-lcl-msl' ? CLOUD_BASE_LINES : !notes.convergence ? NO_LINES : notes.linesBlocked ?? null;
  const isobars = WEATHER_CHANNELS.isobars, lines = WEATHER_CHANNELS.convergenceLines;
  const ridgeNote = ridgeStatus(store);
  return (
    <Sheet id="layers-sheet" title="Layers" clear onClose={onClose}>
      <div class="layers-grid" role="group" aria-label="Forecast fields">
        {FIELDS.map(field => {
          const has = available(field), selected = !intent.ridge && field === shown, record = fieldButton(field);
          const drawn = field === 'lift' ? liftLayerFor(intent.reference) : fieldOf(field) === 'bl-convergence' && forecast.build ? validatedCustomLayer(forecast.build, convergenceLayer(intent.terrainWave)) ?? field : field;
          const legend = has && forecast.build ? legendModel(forecast.build, drawn, intent.units, intent.theme) : null;
          return (
            <button key={field} type="button" class="layers-tile more-field" data-field={field} aria-pressed={selected} data-elsewhere={has ? undefined : ''}
              aria-description={selected && !has ? notes.field : undefined} title={record.detail(forecast.build)} disabled={disabled}
              onPointerEnter={event => { if (event.pointerType !== 'touch' && has) commands.prepareLayer(field); }}
              onClick={() => { if (selected) onKey(); else { commands.selectLayer(field); onClose(); } }}>
              <span class="layers-tile-head">
                <Glyph id={field === 'star-rating' ? 'star' : record.glyph!} width={18} height={18} />
                <span class="layers-tile-title">{record.title}</span>
              </span>
              <span class="layers-tile-ramp" style={legend ? { '--swatch-bg': spectrumGradientCss(legend.stops) } : undefined} aria-hidden="true" />
            </button>
          );
        })}
        {RIDGE_BUILD ? (
          <button type="button" class="layers-tile" data-field="ridge" aria-pressed={intent.ridge} title="Ridge" disabled={disabled}
            data-elsewhere={ridgeNote ? '' : undefined} aria-description={ridgeNote ?? undefined}
            onClick={() => { if (intent.ridge) onKey(); else { commands.selectRidge(); if (ridgeNote) commands.hint(ridgeNote); onClose(); } }}>
            <span class="layers-tile-head">
              <Glyph id="terrain" width={18} height={18} />
              <span class="layers-tile-title">Ridge</span>
            </span>
            <span class="layers-tile-ramp" style={{ '--swatch-bg': climbGradient }} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <div class="more-divider" role="separator" />
      {AIRSPACE_TAG ? switchRow('toggle-airspace', 'Airspace', 'airspace', intent.airspaceVisible, notices.airspaceFar ? 'Zoom in to see airspace' : intent.airspaceVisible && notices.airspaceFailed ? 'Airspace didn\'t load' : null, () => commands.setAirspace(!intent.airspaceVisible), commands.hint) : null}
      {switchRow(isobars.id, isobars.shortLabel, isobars.glyph, intent.isobarsVisible, intent.isobarsVisible && !intent.peeking && notices.skyStatus.isobars === 'unavailable' ? `${isobars.shortLabel} unavailable here` : null, () => commands.toggleWeatherLayer('isobars'))}
      {switchRow(lines.id, lines.shortLabel, lines.glyph, intent.convergenceLinesVisible, linesHere, () => commands.toggleWeatherLayer('convergenceLines'), commands.hint)}
      <div class="more-row" role="group" aria-label="Wind style">
        <Glyph id="wind" width={20} height={20} /><span class="more-row-label">Wind</span>
        <span class="more-choices">
          {WIND_ENCODING_OPTIONS.map(option => (
            <button key={option.id} type="button" aria-pressed={intent.windStyle === option.id} title={option.summary}
              onClick={() => commands.setWind({ style: option.id, visible: true, paused: intent.windPaused, height: intent.windHeight })}>{option.label}</button>
          ))}
        </span>
        <button type="button" class="more-pause" aria-pressed={intent.windPaused} aria-label={intent.windPaused ? 'Play wind' : 'Pause wind'} disabled={!intent.windVisible || intent.windStyle === 'barbs'}
          onClick={() => commands.setWind({ style: intent.windStyle, visible: true, paused: !intent.windPaused, height: intent.windHeight })}>
          <Glyph id={intent.windPaused ? 'play' : 'pause-bars'} width={10} height={12} />
        </button>
      </div>
    </Sheet>
  );
}

/**
 * The drawn Field's key (what it is, its ramp with numbers, opacity and Ascent only as rows, the keys of the overlays
 * in view, then Convergence's Terrain and wave), or an active overlay's key (its legend and on/off switch).
 */
export function KeySheet({ store, commands, overlay, onClose }: Props & { readonly overlay?: 'clouds' | 'rain' }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, channel = overlay && WEATHER_CHANNELS[overlay];
  const title = channel ? channel.title ?? channel.shortLabel : intent.ridge ? 'Ridge' : fieldButton(intent.requestedLayer ?? 'lift').title;
  const on = overlay === 'clouds' ? intent.cloudsVisible : intent.rainVisible;
  const idle = overlay && on && !intent.peeking && store.view.notices.value.skyStatus[overlay] === 'unavailable' ? `${title} unavailable here` : null;
  return (
    <Sheet id="key-sheet" title={title} clear onClose={onClose}>
      <div class="sh-key" data-overlay={overlay}>
        {!overlay && intent.ridge ? switchRow('toggle-ridge-hatches', 'Hazard hatching', null, intent.ridgeHatches, null, () => commands.setRidgeHatches(!intent.ridgeHatches)) : null}
        <LayerKey store={store} commands={commands} overlay={overlay} note={idle} />
        {channel ? switchRow(`key-${channel.id}`, channel.shortLabel, channel.glyph, on, idle, () => commands.toggleWeatherLayer(overlay))
          : !intent.ridge && fieldOf(intent.requestedLayer ?? null) === 'bl-convergence' ? switchRow('toggle-all-motion', 'Terrain and wave', null, intent.terrainWave,
            forecast.layers.some(option => option.id === ALL_MOTION_LAYER) ? null : NO_ALL_MOTION, () => commands.setTerrainWave(!intent.terrainWave), commands.hint) : null}
      </div>
    </Sheet>
  );
}

/** What is on the screen, group by group, and the keys that reach it. */
export function HelpSheet({ onClose }: Pick<Props, 'onClose'>) {
  return <Sheet id="help-sheet" title="Help" rail onClose={onClose}><Help /></Sheet>;
}

/** One home for how the app looks and behaves: units, map and chart themes, offline areas, help, about. */
export function SettingsSheet({ store, commands, onClose, onHelp }: Props & { readonly onHelp: () => void }) {
  const intent = store.view.intent.value;
  const [About, setAbout] = useState<typeof import('../features/controls/about').About | null>(null);
  const progress = packsProgress.value, failed = packsFailed.value, held = packsHeld.value && progress === null;
  return (
    <Sheet id="settings-sheet" title="Settings" rail onClose={onClose}>
      <div class="more-row" role="group" aria-label="Units">
        <span class="more-row-label">Units</span>
        <span class="more-choices">
          <button id="units-metric" type="button" aria-pressed={intent.units === 'metric'} onClick={() => commands.setUnits('metric')}>km · m</button>
          <button id="units-imperial" type="button" aria-pressed={intent.units === 'imperial'} onClick={() => commands.setUnits('imperial')}>mi · ft</button>
        </span>
      </div>
      <div class="more-row more-themes" role="group" aria-label="Map theme ([ and ])">
        <span class="more-row-label">Map</span>
        <span class="more-swatches">
          {THEME_OPTIONS.map(option => (
            <button key={option.id} id={`theme-${option.id}`} type="button" class="more-swatch" aria-pressed={option.id === intent.theme} aria-label={option.label} title={option.label}
              style={{ '--swatch-bg': option.swatch }} onClick={() => commands.setTheme(option.id)} />
          ))}
        </span>
      </div>
      <div class="more-row more-themes" role="group" aria-label="Chart theme">
        <span class="more-row-label">Chart</span>
        <span class="more-swatches">
          {CHART_THEMES.map(option => (
            <button key={option.id} id={`chart-${option.id}`} type="button" class="more-swatch" aria-pressed={option.id === intent.windgramTheme} aria-label={option.label} title={option.label}
              data-ink={option.ink} style={{ '--swatch-bg': option.swatch }} onClick={() => commands.setWindgramTheme(option.id)} />
          ))}
        </span>
      </div>
      {packsSupported() ? (
        <button id="packs-button" type="button" class="more-row packs-row" aria-pressed={packsOpen.value} data-tone={failed ? 'warn' : undefined} data-held={held ? '' : undefined}
          aria-description={progress !== null ? undefined : failed ? 'A download stopped short' : held ? 'Saved areas are whole' : undefined}
          onClick={() => { onClose(); commands.togglePacks(); }}>
          <Glyph id="offline" width={20} height={20} /><span class="more-row-label">Offline areas</span>
          {progress !== null ? <span class="packs-row-state">{Math.floor(progress * 100)}%</span>
            : failed ? <span class="packs-row-state"><Glyph id="retry" width={16} height={16} /></span>
            : held ? <span class="packs-row-state"><Glyph id="check" width={16} height={16} /></span> : null}
        </button>
      ) : null}
      <button id="settings-help" type="button" class="more-row" aria-haspopup="dialog" onClick={onHelp}><Glyph id="info" width={20} height={20} /><span class="more-row-label">Help</span></button>
      <details class="more-about" onToggle={event => {
        const details = event.currentTarget as HTMLDetailsElement;
        if (!details.open) return;
        // Its rows grow below the scrolled sheet: bring them into view once drawn.
        const reveal = () => requestAnimationFrame(() => details.scrollIntoView({ block: 'nearest' }));
        if (About) reveal(); else void import('../features/controls/about').then(module => { setAbout(() => module.About); reveal(); }, () => {});
      }}>
        <summary class="more-row"><Glyph id="model" width={20} height={20} /><span class="more-row-label">About</span></summary>
        {About ? <About view={() => {
          const { build, selectedFrame } = store.view.forecast.value, point = store.view.point.value;
          return { model: build?.manifest.model ?? null, run: build?.manifest.buildId ?? null, point: point.open ? point.at : null,
            time: build?.manifest.frames.find(frame => frame.id === selectedFrame)?.validTime ?? null };
        }} onClearLocation={commands.clearLocationData} /> : null}
      </details>
    </Sheet>
  );
}
