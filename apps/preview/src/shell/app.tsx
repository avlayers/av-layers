import type { ComponentChildren } from 'preact';
import { effect } from '@preact/signals';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { packsFailed, packsProgress } from '../app/pack-wiring';
import type { PreviewCommands } from '../app/preview-commands';
import { routeOpen } from '../app/route-wiring';
import { PeekButton } from '../features/controls/peek-button';
import { DayViewSwitch } from '../features/point/day-view-switch';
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

/** The map's scale bar. */
function Scale({ store }: { store: PreviewStore }) {
  const notices = store.view.notices.value;
  return <p class="distance-scale" aria-label="Map scale" style={{ '--scale-width': `${notices.scaleWidth}px` }}>{notices.scaleText}</p>;
}

/** What the map draws, for screen readers. */
function FrameStatus({ store }: { store: PreviewStore }) {
  return <p id="frame-status" class="sr-only" role="status" aria-live="polite" data-quality={store.view.overlay.value.quality ?? 'none'}>{overlayStatus(store.view).frameStatus}</p>;
}

/** The bottom of the screen, which knows whether a place is open; its children come from `App`, so a point update redraws none of them here. */
function Bottom({ store, children }: { store: PreviewStore; children: ComponentChildren }) {
  const point = store.view.point.value;
  return <div id="map-controls" class="map-controls sh-bottom" data-place={point.open ? point.expanded ? 'detail' : 'glance' : undefined}>{children}</div>;
}

type SheetId = 'layers' | 'key' | 'settings' | 'help';
/** A drag on the Place sheet's grip this far switches between the glance and the charts. */
const GRIP_PX = 24;
/** How long after the first forecast draws the sheets' code is fetched. */
const WARM_MS = 1500;

/**
 * Top right: north-up when the map is turned, launch search, Settings; with a mouse, zoom and Help. The `?` key presses
 * `#help-open` (shortcuts.ts). `loading` names the sheet whose code is still on its way.
 */
function TopRight({ store, commands, help, loading, onSettings, onHelp }: { store: PreviewStore; commands: PreviewCommands; help: boolean; loading: SheetId | null; onSettings: () => void; onHelp: () => void }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value;
  const alert = packsFailed.value && packsProgress.value === null;
  return (
    <aside id="right-rail" class="right-rail" aria-label="Search and settings">
      <button id="north-compass" class="north-compass glass" type="button" aria-label="Reset to north up" title="North up"><Glyph id="compass" width={22} height={22} /></button>
      <SiteSearch units={intent.units} disabled={forecast.mapFailed} onPrepare={commands.prepareSiteSearch} onFind={commands.findSites} onMarks={commands.searchMarks} onLocate={commands.locateForSearch} onOpen={commands.openSite} />
      <div class="map-zoom glass" role="group" aria-label="Map zoom">
        <button class="map-zoom-btn" type="button" aria-label="Zoom in" title="Zoom in (+)" aria-keyshortcuts="+ =" disabled={forecast.mapFailed || forecast.atMaxZoom} onClick={commands.zoomIn}><Glyph id="plus" width={18} height={18} /></button>
        <button class="map-zoom-btn" type="button" aria-label="Zoom out" title="Zoom out (−)" aria-keyshortcuts="-" disabled={forecast.mapFailed || forecast.atMinZoom} onClick={commands.zoomOut}><Glyph id="minus" width={18} height={18} /></button>
      </div>
      <button id="settings-open" type="button" class="rail-button glass" aria-haspopup="dialog" aria-busy={loading === 'settings' || undefined} aria-label="Settings" title="Settings" onClick={onSettings}>
        <Glyph id="settings" width={21} height={21} />
        {alert ? <span class="packs-badge" /> : null}
      </button>
      <button id="help-open" type="button" class="help-button rail-button glass" aria-haspopup="dialog" aria-expanded={help} aria-busy={loading === 'help' || undefined} aria-label="Help" aria-keyshortcuts="?" title="Help (?)" onClick={onHelp}>?</button>
    </aside>
  );
}

/** Bottom left, at the left thumb: where am I, the bare terrain, and the route planner. */
function MapTools({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, location = store.view.location.value;
  return (
    <div class="sh-tools" role="group" aria-label="Map tools">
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
  const grip = useRef<{ y: number; id: number } | null>(null), dragged = useRef(false);
  const toggle = () => { if (point.expanded) commands.collapsePoint?.(); else commands.pointAction('windgram'); };
  return (
    <section class="sh-place" aria-label="Place" hidden={!point.open} data-full={point.full ? '' : undefined}>
      <button type="button" class="sh-grip" aria-label={point.expanded ? 'Back to the summary' : 'Open the Windgram'} aria-expanded={point.expanded}
        onPointerDown={event => {
          dragged.current = false;
          if (event.button !== 0) return;
          grip.current = { y: event.clientY, id: event.pointerId }; event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerUp={event => {
          const start = grip.current; grip.current = null;
          if (!start || start.id !== event.pointerId) return;
          const dy = event.clientY - start.y;
          if (Math.abs(dy) < GRIP_PX) return;
          // A drag up opens the charts; a drag down returns to the glance, and from the glance closes the place. The click that ends a drag is not a tap.
          dragged.current = true;
          if (dy < 0) { if (!point.expanded) commands.pointAction('windgram'); }
          else if (point.expanded) commands.collapsePoint?.(); else commands.closePoint();
        }}
        onPointerCancel={() => { grip.current = null; }}
        onClick={() => { if (dragged.current) dragged.current = false; else toggle(); }}>
        <i aria-hidden="true" />
      </button>
      <PointCard store={store} commands={commands} />
      <PointPanel store={store} commands={commands} />
      <div class="sh-place-bar" hidden={!point.expanded}>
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

type Sheets = Pick<typeof import('./sheets'), 'HelpSheet' | 'KeySheet' | 'LayersSheet' | 'SettingsSheet'>;

/**
 * The sheets' code and styles, apart from the first forecast: fetched a moment after the forecast draws, so the sheets
 * open out of signal too, or at the first tap (`wanted`) if that comes sooner. A load that fails calls `onFail` when a
 * tap is waiting on it, and the next tap asks again.
 */
function useSheets(store: PreviewStore, wanted: boolean, onFail: () => void): Sheets | null {
  const [sheets, setSheets] = useState<Sheets | null>(null);
  const pending = useRef<Promise<void> | null>(null), stale = useRef<HTMLLinkElement[]>([]);
  const load = useCallback(() => pending.current ??= (async () => {
    const failed = new Set<HTMLLinkElement>();
    const note = (event: Event) => { if (event.target instanceof HTMLLinkElement && event.target.rel === 'stylesheet') failed.add(event.target); };
    document.addEventListener('error', note, true);
    try {
      // Vite's loader never asks again for a stylesheet whose request failed: a fresh copy of its link does, and the sheets wait for it.
      const asked = await Promise.allSettled(stale.current.splice(0).filter(link => link.isConnected && !link.sheet).map(link => new Promise<void>((resolve, reject) => {
        const copy = link.cloneNode() as HTMLLinkElement;
        copy.addEventListener('load', () => resolve(), { once: true });
        copy.addEventListener('error', () => reject(new Error('stylesheet')), { once: true });
        link.replaceWith(copy);
      })));
      // Every copy has answered by now, so each one that failed is on record for the next tap.
      const lost = asked.find(result => result.status === 'rejected');
      if (lost) throw lost.reason;
      const { HelpSheet, KeySheet, LayersSheet, SettingsSheet } = await import('./sheets');
      setSheets({ HelpSheet, KeySheet, LayersSheet, SettingsSheet });
    } catch (error) {
      pending.current = null;
      stale.current = [...failed];
      throw error;
    } finally {
      document.removeEventListener('error', note, true);
    }
  })(), []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = effect(() => {
      if (timer === undefined && (store.view.overlay.value.displayed || store.view.wind.value.displayed)) timer = setTimeout(() => void load().catch(() => {}), WARM_MS);
    });
    return () => { stop(); clearTimeout(timer); };
  }, [store, load]);
  const waiting = wanted && !sheets;
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    void load().catch(() => { if (live) onFail(); });
    return () => { live = false; };
  }, [waiting, load, onFail]);
  return sheets;
}

/**
 * The page layout: each view reads its own slice of `store` and calls `commands`, and `App` itself reads none. Model top left, Search and Settings top
 * right, map tools at the left thumb, the wind column at the right thumb, and one bottom stack of Field dock, Place
 * sheet and Clock. A wide screen has no thumb to serve: its Field dock stands beside the model, so nothing
 * moves when the charts open. The controllers find their hosts by the ids given here.
 */
export function App({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const [sheet, setSheet] = useState<SheetId | null>(null);
  const close = useCallback(() => setSheet(null), []);
  const fail = useCallback(() => { close(); commands.hint("Couldn't load: try again"); }, [close, commands]);
  const sheets = useSheets(store, sheet !== null, fail);
  const loading = sheets ? null : sheet;
  const wide = useWide();
  const dock = <FieldDock store={store} commands={commands} loading={loading === 'layers' || loading === 'key'} onLayers={() => setSheet('layers')} onKey={() => setSheet('key')} />;
  return (
    <>
      <button type="button" id="forecast-here" class="sr-only-focusable" aria-keyshortcuts="F" onClick={() => commands.forecastAtCenter()}>Forecast at map centre</button>
      <div id="map" class="map" />
      <header id="topbar" class="topbar"><div class="topbar-row"><ModelPicker store={store} commands={commands} />{wide ? dock : null}</div></header>
      <TopRight store={store} commands={commands} help={sheet === 'help'} loading={loading} onSettings={() => setSheet('settings')} onHelp={() => setSheet(now => now === 'help' ? null : 'help')} />
      <Bottom store={store}>
        <div class="sh-float">
          <MapTools store={store} commands={commands} />
          <Scale store={store} />
          <WindColumn store={store} commands={commands} />
        </div>
        <div id="map-dock" class="sh-stack">
          {wide ? null : dock}
          <PlaceSheet store={store} commands={commands} />
          <footer id="clock-foot" class="sh-clock"><ClockRamp store={store} /><div id="clock" /></footer>
          <FrameStatus store={store} />
        </div>
      </Bottom>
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
