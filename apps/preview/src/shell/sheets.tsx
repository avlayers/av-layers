import { resolvedClimbUnit, resolvedWindUnit } from '@av/client';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { attachSheetDrag } from './sheet-drag';
import { MODAL_CLOSE_PX } from './gesture-tokens';
import { register } from '../app/dismiss-stack';
import { packsFailed, packsHeld, packsOpen, packsProgress } from '../app/pack-wiring';
import type { PreviewCommands } from '../app/preview-commands';
import { fixture } from '../app/services';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import { LayerKey } from '../features/controls/layer-key';
import { ALL_MOTION_LAYER, CLOUD_BASE_LINES, CLOUD_COVER_OVERLAY, cloudsPrecluded, fieldOf, LAYER_FIELDS, NO_ALL_MOTION, NO_LINES } from '../features/controls/field-overlays';
import { fieldNotes } from '../features/controls/legend-model';
import { WIND_ENCODING_OPTIONS } from '../features/controls/topbar-model';
import { controlsDisabled } from '../features/forecast/forecast-model';
import { packsSupported } from '../features/packs/pack-flag';
import { RIDGE_EXPERIMENTAL_LABEL } from '../features/ridge/ridge-status';
import { fieldButton, WEATHER_CHANNELS } from '../layers/channels';
import type { PreviewStore } from '../stores/app-store';
import { THEME_OPTIONS } from '../themes/registry';
import { CHART_THEMES } from '../themes/windgram';
import { Glyph, type GlyphId } from '../ui/glyphs';
import { fieldChoice, useFieldIntent } from './field-dock';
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
function Sheet({ id, title, badge, rail, clear, onClose, children }: { id: string; title: string; badge?: string; rail?: boolean; clear?: boolean; onClose: () => void; children: ComponentChildren }) {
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
          <h2>{title}{badge ? <span class="exp-badge">{badge}</span> : null}</h2>
          <button type="button" class="sh-sheet-close" aria-label="Close" onClick={onClose}><Glyph id="close" width={13} height={13} /></button>
        </header>
        <div class="sh-sheet-body">{children}</div>
      </section>
    </>
  );
}

/** A switch row. One that would draw nothing here says why when it is turned on (`say`). */
const switchRow = (id: string, label: string, glyph: GlyphId | null, on: boolean, idle: string | null, act: () => void, say?: (text: string) => void, badge?: string) => (
  <button id={id} type="button" role="switch" class="more-row" aria-checked={on} data-idle={idle ? '' : undefined} title={idle ?? undefined} aria-description={idle ?? undefined} onClick={() => { if (idle && !on) say?.(idle); act(); }}>
    {glyph ? <Glyph id={glyph} width={20} height={20} /> : null}<span class="more-row-label">{label}</span>{badge ? <span class="exp-badge">{badge}</span> : null}<span class="switch" aria-hidden="true" />
  </button>
);

/** What draws over the map beside the Field: the expert Fields, the line overlays and the wind's drawing style. */
export function LayersSheet({ store, commands, onClose, onKey }: Props & { readonly onKey: () => void }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, notices = store.view.notices.value;
  const notes = fieldNotes(intent, forecast.build, fixture, forecast.resolving), disabled = controlsDisabled(forecast);
  const shown = fieldOf(intent.requestedLayer ?? null), fields = useFieldIntent();
  const linesHere = shown === 'surface-lcl-msl' ? CLOUD_BASE_LINES : !notes.convergence ? NO_LINES : notes.linesBlocked ?? null;
  const isobars = WEATHER_CHANNELS.isobars, lines = WEATHER_CHANNELS.convergenceLines;
  return (
    <Sheet id="layers-sheet" title="Layers" clear onClose={onClose}>
      <div class="layers-grid" role="group" aria-label="Forecast fields">
        {LAYER_FIELDS.map(field => {
          const { has, selected, record, fill, note, prepare, choose } = fieldChoice(store, commands, field, notes.field);
          return (
            <button key={field} type="button" class="layers-tile" data-field={field} aria-pressed={selected} data-elsewhere={has ? undefined : ''}
              aria-description={note} aria-keyshortcuts={record.shortcut} title={record.detail(forecast.build)} disabled={disabled}
              onPointerEnter={event => fields.enter(event, prepare)} onPointerLeave={fields.cancel}
              onClick={() => { if (selected) onKey(); else { choose(); onClose(); } fields.cancel(); }}>
              <span class="layers-tile-head">
                <Glyph id={field === 'star-rating' ? 'star' : record.glyph!} width={18} height={18} />
                <span class="layers-tile-title">{record.title}</span>
                {record.experimental ? <span class="exp-badge">{RIDGE_EXPERIMENTAL_LABEL}</span> : null}
              </span>
              <span class="layers-tile-ramp" style={fill ? { '--swatch-bg': fill } : undefined} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      <div class="more-divider" role="separator" />
      {AIRSPACE_TAG ? switchRow('toggle-airspace', 'Airspace', 'airspace', intent.airspaceVisible, notices.airspaceFar ? 'Zoom in to see airspace' : intent.airspaceVisible && notices.airspaceFailed ? 'Airspace didn\'t load' : null, () => commands.setAirspace(!intent.airspaceVisible), commands.hint) : null}
      {switchRow(isobars.id, isobars.shortLabel, isobars.glyph, intent.isobarsVisible, intent.isobarsVisible && !intent.peeking && notices.skyStatus.isobars === 'unavailable' ? `${isobars.shortLabel} unavailable here` : null, () => commands.toggleWeatherLayer('isobars'))}
      {switchRow(lines.id, lines.shortLabel, lines.glyph, intent.convergenceLinesVisible, linesHere, () => commands.toggleWeatherLayer('convergenceLines'), commands.hint, lines.experimental ? RIDGE_EXPERIMENTAL_LABEL : undefined)}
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
      <div class="more-divider" role="separator" />
      <button id="layers-share" type="button" class="more-row" onClick={() => { onClose(); commands.shareView?.(); }}>
        <Glyph id="share" width={20} height={20} /><span class="more-row-label">Share view</span>
      </button>
    </Sheet>
  );
}

/**
 * The drawn Field's key (what it is, its ramp with numbers, opacity and Ascent only as rows, the keys of the overlays
 * in view, then Convergence's Terrain and wave), or an active overlay's key (its legend and on/off switch).
 */
export function KeySheet({ store, commands, overlay, onClose }: Props & { readonly overlay?: 'clouds' | 'rain' }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, channel = overlay && WEATHER_CHANNELS[overlay];
  const activeField = fieldButton(intent.ridge ? 'ridge' : intent.requestedLayer ?? 'lift');
  const title = channel ? channel.title ?? channel.shortLabel : activeField.title;
  const precluded = overlay === 'clouds' && cloudsPrecluded(intent);
  const on = overlay === 'clouds' ? intent.cloudsVisible && !precluded : intent.rainVisible;
  const idle = precluded ? CLOUD_COVER_OVERLAY : overlay && on && !intent.peeking && store.view.notices.value.skyStatus[overlay] === 'unavailable' ? `${title} unavailable here` : null;
  return (
    <Sheet id="key-sheet" title={title} badge={!overlay && activeField.experimental ? RIDGE_EXPERIMENTAL_LABEL : undefined} clear onClose={onClose}>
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
  const intent = store.view.intent.value, u = intent.units;
  const [About, setAbout] = useState<typeof import('../features/controls/about').About | null>(null);
  const progress = packsProgress.value, failed = packsFailed.value, held = packsHeld.value && progress === null;
  const wind = resolvedWindUnit(u), climb = resolvedClimbUnit(u);
  const seg = (label: string, aria: string, opts: readonly (readonly [string, string, boolean, () => void])[]) => (
    <div class="more-row" role="group" aria-label={aria}>
      <span class="more-row-label">{label}</span>
      <span class="more-choices">{opts.map(([id, text, on, pick]) => <button key={id} id={id} type="button" aria-pressed={on} onClick={pick}>{text}</button>)}</span>
    </div>
  );
  return (
    <Sheet id="settings-sheet" title="Settings" rail onClose={onClose}>
      {seg('Units', 'Units', [
        ['units-metric', 'km · m', u.system === 'metric', () => commands.setUnits({ ...u, system: 'metric' })],
        ['units-imperial', 'mi · ft', u.system === 'imperial', () => commands.setUnits({ ...u, system: 'imperial' })],
      ])}
      {seg('Wind', 'Wind units', [
        ['wind-kmh', 'km/h', wind === 'km/h', () => commands.setUnits({ ...u, wind: 'km/h' })],
        ['wind-mph', 'mph', wind === 'mph', () => commands.setUnits({ ...u, wind: 'mph' })],
      ])}
      {seg('Climb', 'Climb units', [
        ['climb-ms', 'm/s', climb === 'm/s', () => commands.setUnits({ ...u, climb: 'm/s' })],
        ['climb-fpm', 'ft/min', climb === 'ft/min', () => commands.setUnits({ ...u, climb: 'ft/min' })],
      ])}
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
