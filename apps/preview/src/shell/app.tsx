import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { packsFailed, packsProgress } from '../app/pack-wiring';
import type { PreviewCommands } from '../app/preview-commands';
import { routeOpen } from '../app/route-wiring';
import { DayViewSwitch } from '../features/controls/bottom-dock';
import { PeekButton } from '../features/controls/field-row';
import { ModelPicker } from '../features/controls/model-picker';
import { overlayStatus } from '../features/controls/notices-model';
import { Toasts } from '../features/controls/toasts';
import { controlsDisabled } from '../features/forecast/forecast-model';
import { PointCard } from '../features/point/point-card';
import { PointPanel } from '../features/point/point-panel';
import { isPhoneLayout, PHONE_MEDIA } from '../platform/layout';
import { SiteSearch } from '../features/sites/site-search-box';
import type { PreviewStore } from '../stores/app-store';
import { Glyph } from '../ui/glyphs';
import { ClockRamp, FieldDock } from './field-dock';
import { WindColumn } from './wind-column';
import './shell.css';

/** The run's freshness for screen readers; its own component, so a notices change re-renders only this line. */
function Freshness({ store }: { store: PreviewStore }) {
  return <p id="freshness" class="sr-only">{store.view.notices.value.freshness}</p>;
}

type SheetId = 'layers' | 'key' | 'settings' | 'help';
/** A drag on the Place sheet's grip this far switches between the glance and the charts. */
const GRIP_PX = 24;

/**
 * The conventional settings gear: Feather's `settings` outline (MIT, THIRD_PARTY_NOTICES.txt). Drawn here and not in the
 * glyph table, which the launch pages load too.
 */
const Gear = () => (
  <svg class="glyph" viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
  </svg>
);

/**
 * Top right: north-up when the map is turned, launch search, Settings; with a mouse, zoom and Help. The `?` key opens
 * `#shortcut-help` (shortcuts.ts), and that opens the Help sheet.
 */
function TopRight({ store, commands, help, onSettings, onHelp }: { store: PreviewStore; commands: PreviewCommands; help: boolean; onSettings: () => void; onHelp: (open: boolean) => void }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value;
  const alert = packsFailed.value && packsProgress.value === null;
  return (
    <aside id="right-rail" class="right-rail u2-rail" aria-label="Search and settings">
      <button id="north-compass" class="north-compass glass" type="button" aria-label="Reset to north up" title="North up"><Glyph id="compass" width={22} height={22} /></button>
      <SiteSearch units={intent.units} disabled={forecast.mapFailed} onPrepare={commands.prepareSiteSearch} onFind={commands.findSites} onMarks={commands.searchMarks} onLocate={commands.locateForSearch} onOpen={commands.openSite} />
      <div class="map-zoom glass" role="group" aria-label="Map zoom">
        <button class="map-zoom-btn" type="button" aria-label="Zoom in" title="Zoom in (+)" aria-keyshortcuts="+ =" disabled={forecast.mapFailed || forecast.atMaxZoom} onClick={commands.zoomIn}><Glyph id="plus" width={18} height={18} /></button>
        <button class="map-zoom-btn" type="button" aria-label="Zoom out" title="Zoom out (−)" aria-keyshortcuts="-" disabled={forecast.mapFailed || forecast.atMinZoom} onClick={commands.zoomOut}><Glyph id="minus" width={18} height={18} /></button>
      </div>
      <button id="settings-open" type="button" class="rail-button glass" aria-haspopup="dialog" aria-label="Settings" title="Settings" onClick={onSettings}>
        <Gear />
        {alert ? <span class="packs-badge" /> : null}
      </button>
      <details id="shortcut-help" class="shortcut-help" open={help} onToggle={event => onHelp(event.currentTarget.open)}>
        <summary class="shortcut-help-toggle rail-button glass" aria-haspopup="dialog" aria-label="Help" aria-keyshortcuts="?" title="Help (?)">?</summary>
      </details>
    </aside>
  );
}

/** Bottom left, at the left thumb: where am I, the bare terrain, and the route planner. */
function MapTools({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, location = store.view.location.value;
  return (
    <div class="u2-tools" role="group" aria-label="Map tools">
      <button class="locate rail-button glass" type="button" aria-label="Go to current location" aria-busy={location.busy} disabled={location.busy || forecast.mapFailed} onClick={commands.locate}>
        <Glyph id="locate" width={21} height={21} />
      </button>
      <PeekButton peeking={intent.peeking} disabled={controlsDisabled(forecast)} onPeek={commands.setPeeking} />
      <button id="route-button" type="button" class="rail-button route-button glass" aria-pressed={routeOpen.value} aria-label="Route planner" title="Plan a route (X)"
        aria-keyshortcuts="X" disabled={forecast.mapFailed} onClick={commands.toggleRoute}>
        <Glyph id="route-planner" width={21} height={21} />
      </button>
    </div>
  );
}

/** The Place sheet: the point card as the glance and its Windgram, Sounding, Meteogram and Models as the charts, on one surface above the Clock. */
function PlaceSheet({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const point = store.view.point.value, intent = store.view.intent.value;
  const grip = useRef<{ y: number; id: number } | null>(null);
  const toggle = () => { if (point.expanded) commands.collapsePoint?.(); else commands.pointAction('windgram'); };
  return (
    <section class="u2-place" aria-label="Place" hidden={!point.open} data-full={point.full ? '' : undefined}>
      <button type="button" class="u2-grip" aria-label={point.expanded ? 'Back to the summary' : 'Open the Windgram'} aria-expanded={point.expanded}
        onPointerDown={event => { grip.current = { y: event.clientY, id: event.pointerId }; event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerUp={event => {
          const start = grip.current; grip.current = null;
          if (!start || start.id !== event.pointerId) return;
          const dy = event.clientY - start.y;
          // A drag up opens the charts; a drag down returns to the glance, and from the glance closes the place; a tap switches.
          if (dy <= -GRIP_PX) { if (!point.expanded) commands.pointAction('windgram'); }
          else if (dy >= GRIP_PX) { if (point.expanded) commands.collapsePoint?.(); else commands.closePoint(); }
          else toggle();
        }}
        onPointerCancel={() => { grip.current = null; }}
        onClick={event => { if (event.detail === 0) toggle(); }}>
        <i aria-hidden="true" />
      </button>
      <PointCard store={store} commands={commands} />
      <PointPanel store={store} commands={commands} />
      <div class="u2-place-bar" hidden={!point.expanded}>
        <div id="windgram-bar" class="windgram-bar" />
        <DayViewSwitch mode={intent.pointViewMode} hidden={!point.expanded} onMode={commands.setPointViewMode} />
      </div>
    </section>
  );
}

/** Whether the window is wider than a phone, kept current as it resizes or turns. */
function useWide(): boolean {
  const [wide, setWide] = useState(() => !isPhoneLayout());
  useLayoutEffect(() => {
    const query = globalThis.matchMedia?.(PHONE_MEDIA);
    if (!query) return;
    const sync = () => setWide(!query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);
  return wide;
}

/**
 * The page layout: each view reads its own slice of `store` and calls `commands`. Model top left, Search and Settings top
 * right, map tools at the left thumb, the wind column at the right thumb, and one bottom stack of Field dock, Place
 * sheet and Clock. A wide screen has no thumb to serve: its Field dock stands beside the model, so nothing
 * moves when the charts open. The controllers find their hosts by the ids given here.
 */
export function App({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const [sheet, setSheet] = useState<SheetId | null>(null);
  const close = useCallback(() => setSheet(null), []);
  // The sheets and their styles load on the first open.
  const [sheets, setSheets] = useState<Pick<typeof import('./sheets'), 'HelpSheet' | 'KeySheet' | 'LayersSheet' | 'SettingsSheet'> | null>(null);
  useEffect(() => { if (sheet && !sheets) void import('./sheets').then(({ HelpSheet, KeySheet, LayersSheet, SettingsSheet }) => setSheets({ HelpSheet, KeySheet, LayersSheet, SettingsSheet }), close); }, [sheet, sheets, close]);
  const notices = store.view.notices.value, point = store.view.point.value, wide = useWide();
  const dock = <FieldDock store={store} commands={commands} onLayers={() => setSheet('layers')} onKey={() => setSheet('key')} />;
  return (
    <>
      <button type="button" id="forecast-here" class="sr-only-focusable" aria-keyshortcuts="F" onClick={() => commands.forecastAtCenter()}>Forecast at map centre</button>
      <div id="map" class="map" />
      <header id="topbar" class="topbar"><div class="topbar-row"><ModelPicker store={store} commands={commands} />{wide ? dock : null}</div></header>
      <TopRight store={store} commands={commands} help={sheet === 'help'} onSettings={() => setSheet('settings')} onHelp={open => setSheet(now => open ? 'help' : now === 'help' ? null : now)} />
      <div id="map-controls" class="map-controls u2-bottom" data-place={point.open ? point.expanded ? 'detail' : 'glance' : undefined}>
        <div class="u2-float">
          <MapTools store={store} commands={commands} />
          <p class="distance-scale" aria-label="Map scale" style={{ '--scale-width': `${notices.scaleWidth}px` }}>{notices.scaleText}</p>
          <WindColumn store={store} commands={commands} />
        </div>
        <div id="map-dock" class="u2-stack">
          {wide ? null : dock}
          <PlaceSheet store={store} commands={commands} />
          <footer class="u2-clock"><ClockRamp store={store} /><div id="compact-timeline" class="compact-timeline-host" /></footer>
          <p id="frame-status" class="sr-only" role="status" aria-live="polite" data-quality={store.view.overlay.value.quality ?? 'none'}>{overlayStatus(store.view).frameStatus}</p>
        </div>
      </div>
      {/* The wind controller's own slider host; the wind column drives the same commands. */}
      {sheets && sheet === 'layers' ? <sheets.LayersSheet store={store} commands={commands} onClose={close} onKey={() => setSheet('key')} /> : null}
      {sheets && sheet === 'key' ? <sheets.KeySheet store={store} commands={commands} onClose={close} /> : null}
      {sheets && sheet === 'settings' ? <sheets.SettingsSheet store={store} commands={commands} onClose={close} onHelp={() => setSheet('help')} /> : null}
      {sheets && sheet === 'help' ? <sheets.HelpSheet onClose={close} /> : null}
      <Toasts store={store} commands={commands} />
      <Freshness store={store} />
      <div id="route-host" />
      <div id="packs-host" />
    </>
  );
}
