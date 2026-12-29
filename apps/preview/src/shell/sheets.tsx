import { resolvedClimbUnit, resolvedWindUnit } from '@av/client';
import type { AppVersion } from '@av/versions';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { attachSheetDrag } from './sheet-drag';
import { MODAL_CLOSE_PX } from './gesture-tokens';
import { register } from '../app/dismiss-stack';
import { packsFailed, packsHeld, packsOpen, packsProgress } from '../app/pack-wiring';
import type { PreviewCommands } from '../app/preview-commands';
import { fixture } from '../app/services';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import { SATELLITE_TILES, satelliteSeasonOptions } from '../features/map/basemap';
import { online } from '../platform/network';
import { LayerKey } from '../features/controls/layer-key';
import { ALL_MOTION_LAYER, CLOUD_COVER_OVERLAY, cloudsPrecluded, fieldOf, LAYER_FIELDS, NO_ALL_MOTION, NO_LINES } from '../features/controls/field-overlays';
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
function Sheet({ id, title, badge, rail, clear, onLayers, onClose, children }: { id: string; title: string; badge?: string; rail?: boolean; clear?: boolean; onLayers?: () => void; onClose: () => void; children: ComponentChildren }) {
  const sheet = useRef<HTMLElement>(null), scrim = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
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
          {onLayers ? <button type="button" class="sh-sheet-btn" aria-label="Layers" title="Layers" onClick={onLayers}><Glyph id="field" width={16} height={16} /></button> : null}
          <button type="button" class="sh-sheet-close" aria-label="Close" onClick={onClose}><Glyph id="close" width={13} height={13} /></button>
        </header>
        <div class="sh-sheet-body">{children}</div>
      </section>
    </>
  );
}

const rowLabel = (label: string, glyph?: GlyphId | null) => <>{glyph ? <Glyph id={glyph} width={20} height={20} /> : null}<span class="more-row-label">{label}</span></>;

const seg = (label: string, aria: string, opts: readonly (readonly [string | undefined, string, boolean, () => void, string?])[], glyph?: GlyphId, end?: ComponentChildren) => (
  <div class="more-row" role="group" aria-label={aria}>
    {rowLabel(label, glyph)}
    <span class="more-choices">{opts.map(([id, text, on, pick, tip]) => <button key={id ?? text} id={id} type="button" aria-pressed={on} title={tip} onClick={pick}>{text}</button>)}</span>
    {end}
  </div>
);

const unavail = (what: string) => `${what} unavailable here`;

const swatches = <T extends { readonly id: string; readonly label: string; readonly swatch: string; readonly ink?: string }>(
  label: string, aria: string, prefix: string, active: string, opts: readonly T[], pick: (id: T['id']) => void
) => (
  <div class="more-row more-themes" role="group" aria-label={aria}>
    {rowLabel(label)}
    <span class="more-swatches">
      {opts.map(o => (
        <button key={o.id} id={`${prefix}-${o.id}`} type="button" class="more-swatch" aria-pressed={o.id === active} aria-label={o.label} title={o.label}
          data-ink={o.ink} style={{ '--swatch-bg': o.swatch }} onClick={() => pick(o.id)} />
      ))}
    </span>
  </div>
);

/** A switch row. One that would draw nothing here says why when it is turned on (`say`). */
const switchRow = (id: string, label: string, glyph: GlyphId | null, on: boolean, idle: string | null, act: () => void, say?: (text: string) => void, badge?: string) => (
  <button id={id} type="button" role="switch" class="more-row" aria-checked={on} data-idle={idle ? '' : undefined} title={idle ?? undefined} aria-description={idle ?? undefined} onClick={() => { if (idle && !on) say?.(idle); act(); }}>
    {rowLabel(label, glyph)}{badge ? <span class="exp-badge">{badge}</span> : null}<span class="switch" aria-hidden="true" />
  </button>
);

/** What draws over the map beside the Field: the expert Fields, the line overlays and the wind's drawing style. */
export function LayersSheet({ store, commands, onClose, onKey }: Props & { readonly onKey: () => void }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, notices = store.view.notices.value;
  const notes = fieldNotes(intent, forecast.build, fixture, forecast.resolving), disabled = controlsDisabled(forecast);
  const fields = useFieldIntent();
  const linesHere = !notes.convergence ? NO_LINES : notes.linesBlocked ?? null;
  const isobars = WEATHER_CHANNELS.isobars, lines = WEATHER_CHANNELS.convergenceLines;
  const satSeasons = SATELLITE_TILES && intent.satelliteVisible ? satelliteSeasonOptions(online.value) : null;
  const didntLoad = (on: boolean, bad?: boolean, what?: string) => on && bad ? `${what} didn't load` : null;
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
      {SATELLITE_TILES ? switchRow('toggle-satellite', 'Satellite', 'satellite', intent.satelliteVisible, !online.value ? 'Offline: satellite unavailable' : didntLoad(intent.satelliteVisible, notices.satelliteFailed, 'Satellite'), () => commands.setSatellite(!intent.satelliteVisible), commands.hint) : null}
      {satSeasons ? seg('Season', 'Satellite season', satSeasons.map(([id, text, tip]) => [`sat-${id}`, text, intent.satelliteSeason === id, () => commands.setSatelliteSeason?.(id), tip]), 'day') : null}
      {AIRSPACE_TAG ? switchRow('toggle-airspace', 'Airspace', 'airspace', intent.airspaceVisible, notices.airspaceFar ? 'Zoom in to see airspace' : didntLoad(intent.airspaceVisible, notices.airspaceFailed, 'Airspace'), () => commands.setAirspace(!intent.airspaceVisible), commands.hint) : null}
      {switchRow('toggle-launches', 'Launches', 'launch', intent.sitesVisible, null, () => commands.setLaunches(!intent.sitesVisible))}
      {switchRow(isobars.id, isobars.shortLabel, isobars.glyph, intent.isobarsVisible, intent.isobarsVisible && !intent.peeking && notices.skyStatus.isobars === 'unavailable' ? unavail(isobars.shortLabel) : null, () => commands.toggleWeatherLayer('isobars'))}
      {switchRow(lines.id, lines.shortLabel, lines.glyph, intent.convergenceLinesVisible, linesHere, () => commands.toggleWeatherLayer('convergenceLines'), commands.hint, lines.experimental ? RIDGE_EXPERIMENTAL_LABEL : undefined)}
      {seg('Wind', 'Wind style', WIND_ENCODING_OPTIONS.map(o => [undefined, o.label, intent.windStyle === o.id, () => commands.setWind({ style: o.id, visible: true, paused: intent.windPaused, height: intent.windHeight }), o.summary]), 'wind',
        <button type="button" class="more-pause" aria-pressed={intent.windPaused} aria-label={intent.windPaused ? 'Play wind' : 'Pause wind'} disabled={!intent.windVisible || intent.windStyle === 'barbs'}
          onClick={() => commands.setWind({ style: intent.windStyle, visible: true, paused: !intent.windPaused, height: intent.windHeight })}>
          <Glyph id={intent.windPaused ? 'play' : 'pause-bars'} width={10} height={12} />
        </button>)}
      <div class="more-divider" role="separator" />
      <button id="layers-share" type="button" class="more-row" onClick={() => { onClose(); commands.shareView?.(); }}>
        {rowLabel('Share view', 'share')}
      </button>
    </Sheet>
  );
}

/**
 * The drawn Field's key (what it is, its ramp with numbers, opacity and Ascent only as rows, the keys of the overlays
 * in view, then Convergence's Terrain and wave), or an active overlay's key (its legend and on/off switch).
 */
export function KeySheet({ store, commands, overlay, onLayers, onClose }: Props & { readonly overlay?: 'clouds' | 'rain'; readonly onLayers?: () => void }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, channel = overlay && WEATHER_CHANNELS[overlay];
  const special = intent.ridge ? 'ridge' : intent.xcDistance ? 'xc-distance' : null;
  const activeField = fieldButton(special ?? intent.requestedLayer ?? 'lift');
  const title = channel ? channel.title ?? channel.shortLabel : activeField.title;
  const precluded = overlay === 'clouds' && cloudsPrecluded(intent);
  const on = overlay === 'clouds' ? intent.cloudsVisible && !precluded : intent.rainVisible;
  const idle = precluded ? CLOUD_COVER_OVERLAY : overlay && on && !intent.peeking && store.view.notices.value.skyStatus[overlay] === 'unavailable' ? unavail(title) : null;
  const badge = !overlay ? (special === 'xc-distance' && intent.xcWindow !== 'hour' ? 'Day peak' : activeField.experimental ? RIDGE_EXPERIMENTAL_LABEL : undefined) : undefined;
  return (
    <Sheet id="key-sheet" title={title} badge={badge} clear onLayers={!overlay ? onLayers : undefined} onClose={onClose}>
      <div class="sh-key" data-overlay={overlay}>
        {!overlay && special === 'ridge' ? switchRow('toggle-ridge-hatches', 'Hazard hatching', null, intent.ridgeHatches, null, () => commands.setRidgeHatches(!intent.ridgeHatches)) : null}
        {!overlay && special === 'xc-distance' ? switchRow('toggle-xc-hatches', 'Hazard hatching', null, intent.xcHatches !== false, null, () => commands.setXcHatches(intent.xcHatches === false)) : null}
        <LayerKey store={store} commands={commands} overlay={overlay} note={idle} />
        {channel ? switchRow(`key-${channel.id}`, channel.shortLabel, channel.glyph, on, idle, () => commands.toggleWeatherLayer(overlay))
          : !special && fieldOf(intent.requestedLayer ?? null) === 'bl-convergence' ? switchRow('toggle-all-motion', 'Terrain and wave', null, intent.terrainWave,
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
export function SettingsSheet({ store, commands, versions, onClose, onHelp }: Props & { readonly versions: readonly AppVersion[]; readonly onHelp: () => void }) {
  const intent = store.view.intent.value, u = intent.units;
  const [about, setAbout] = useState<typeof import('../features/controls/about') | null>(null);
  const progress = packsProgress.value, failed = packsFailed.value, held = packsHeld.value && progress === null;
  const packState = progress !== null ? `${Math.floor(progress * 100)}%` : failed ? <Glyph id="retry" width={16} height={16} /> : held ? <Glyph id="check" width={16} height={16} /> : null;
  const wind = resolvedWindUnit(u), climb = resolvedClimbUnit(u), setU = (p: Partial<typeof u>) => () => commands.setUnits({ ...u, ...p });
  return (
    <Sheet id="settings-sheet" title="Settings" rail onClose={onClose}>
      {seg('Units', 'Units', [['units-metric', 'km · m', u.system === 'metric', setU({ system: 'metric' })], ['units-imperial', 'mi · ft', u.system === 'imperial', setU({ system: 'imperial' })]])}
      {seg('Wind', 'Wind units', [['wind-kmh', 'km/h', wind === 'km/h', setU({ wind: 'km/h' })], ['wind-mph', 'mph', wind === 'mph', setU({ wind: 'mph' })]])}
      {seg('Climb', 'Climb units', [['climb-ms', 'm/s', climb === 'm/s', setU({ climb: 'm/s' })], ['climb-fpm', 'ft/min', climb === 'ft/min', setU({ climb: 'ft/min' })]])}
      {swatches('Map', 'Map theme ([ and ])', 'theme', intent.theme, THEME_OPTIONS, id => commands.setTheme(id))}
      {swatches('Chart', 'Chart theme', 'chart', intent.windgramTheme, CHART_THEMES, id => commands.setWindgramTheme(id))}
      {packsSupported() ? (
        <button id="packs-button" type="button" class="more-row packs-row" aria-pressed={packsOpen.value} data-tone={failed ? 'warn' : undefined} data-held={held ? '' : undefined}
          aria-description={progress !== null ? undefined : failed ? 'A download stopped short' : held ? 'Saved areas are whole' : undefined}
          onClick={() => { onClose(); commands.togglePacks(); }}>
          {rowLabel('Offline areas', 'offline')}
          {packState ? <span class="packs-row-state">{packState}</span> : null}
        </button>
      ) : null}
      <button id="settings-help" type="button" class="more-row" aria-haspopup="dialog" onClick={onHelp}>{rowLabel('Help', 'info')}</button>
      {versions[1] ? seg('Version', 'Version', versions.map(({ name, path }) => [undefined, name, name === 'v1', () => location.assign(path + location.search)])) : null}
      <details class="more-about" onToggle={event => {
        const details = event.currentTarget;
        if (!details.open) return;
        // Its rows grow below the scrolled sheet: bring them into view once drawn.
        const reveal = () => requestAnimationFrame(() => details.scrollIntoView({ block: 'nearest' }));
        if (about) reveal(); else void import('../features/controls/about').then(({ About, reportView }) => { setAbout({ About, reportView }); reveal(); }, () => {});
      }}>
        <summary class="more-row">{rowLabel('About', 'model')}</summary>
        {about ? <about.About view={() => about.reportView(store.view)} onClearLocation={commands.clearLocationData} /> : null}
      </details>
    </Sheet>
  );
}
