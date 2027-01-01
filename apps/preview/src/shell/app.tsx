import { loadVersions, type AppVersion } from '@av/versions';
import { render, type ComponentChildren } from 'preact';
import { effect, useComputed } from '@preact/signals';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { PreviewApp } from '../app/create-preview-app';
import { packsFailed, packsProgress } from '../app/pack-wiring';
import type { PreviewCommands } from '../app/preview-commands';
import { offlineFixture } from '../app/services';
import { closeSnowglobe, openSnowglobe, snowglobeOpen } from '../app/snowglobe-state';
import { routeOpen } from '../app/route-wiring';
import { PeekButton } from '../features/controls/peek-button';
import { DayViewSwitch } from '../features/point/day-view-switch';
import { ModelPicker } from '../features/controls/model-picker';
import { overlayStatus } from '../features/controls/notices-model';
import { Toasts } from '../features/controls/toasts';
import { controlsDisabled } from '../features/forecast/forecast-model';
import { PointCard } from '../features/point/point-card';
import { PointPanel } from '../features/point/point-panel';
import { SiteSearch } from '../features/sites/site-search-box';
import { constrainedNetwork } from '../platform/connection';
import { importWithStyles } from '../platform/import-with-styles';
import type { PreviewStore } from '../stores/app-store';
import { Glyph } from '../ui/glyphs';
import { register } from '../app/dismiss-stack';
import { ClockRamp, FieldDock } from './field-dock';
import { HOVER_PEEK_MS } from './gesture-tokens';
import { WindColumn } from './wind-column';
import '../ui/map.css';
import '../features/controls/model-picker.css';
import '../features/controls/right-rail.css';
import '../features/sites/site-search.css';
import '../features/location/location.css';
import '../features/controls/map-controls.css';
import '../features/point/point-widgets.css';
import '../features/point/point-card.css';
import '../features/point/point-card-map.css';
import '../features/lift-map/reticle.css';
import './shell.css';

/** Mount the first view once its code and styles are ready. */
export function mountApp(app: PreviewApp, root: HTMLElement) {
  render(<App {...app} />, root);
  return () => render(null, root);
}

/** The run's freshness for screen readers; its own component, so a notices change re-renders only this line. */
function Freshness({ store }: { store: PreviewStore }) {
  const freshness = useComputed(() => store.view.notices.value.freshness).value;
  return <p id="freshness" class="sr-only">{freshness}</p>;
}

/** The map's scale bar. */
function Scale({ store }: { store: PreviewStore }) {
  const scaleWidth = useComputed(() => store.view.notices.value.scaleWidth).value;
  const scaleText = useComputed(() => store.view.notices.value.scaleText).value;
  return <p class="distance-scale" aria-label="Map scale" style={{ '--scale-width': `${scaleWidth}px` }}>{scaleText}</p>;
}

/** What the map draws, for screen readers. */
function FrameStatus({ store }: { store: PreviewStore }) {
  return <p id="frame-status" class="sr-only" role="status" aria-live="polite" data-quality={store.view.overlay.value.quality ?? 'none'}>{overlayStatus(store.view)}</p>;
}

/** The bottom of the screen, which knows whether a place is open; its children come from `App`, so a point update redraws none of them here. */
function Bottom({ store, children }: { store: PreviewStore; children: ComponentChildren }) {
  const place = useComputed(() => {
    const point = store.view.point.value;
    return point.open ? point.expanded ? 'detail' : 'glance' : undefined;
  }).value;
  return <div id="map-controls" class="map-controls sh-bottom" data-place={place}>{children}</div>;
}

type SheetId = 'layers' | 'key' | 'clouds' | 'rain' | 'settings' | 'help' | 'guide';
/** How long after the first forecast draws the sheets' code is fetched. */
const WARM_MS = 1500;

/**
 * Top right: north-up when the map is turned, launch search, where am I, Settings; with a mouse, zoom and Help. The `?` key presses
 * `#help-open` (shortcuts.ts). `loading` names the sheet whose code is still on its way.
 */
function TopRight({ store, commands, help, loading, onSettings, onHelp }: { store: PreviewStore; commands: PreviewCommands; help: boolean; loading: SheetId | null; onSettings: () => void; onHelp: () => void }) {
  const units = useComputed(() => store.view.intent.value.units).value;
  const mapReady = useComputed(() => store.view.forecast.value.mapReady).value;
  const mapFailed = useComputed(() => store.view.forecast.value.mapFailed).value;
  const atMaxZoom = useComputed(() => store.view.forecast.value.atMaxZoom).value;
  const atMinZoom = useComputed(() => store.view.forecast.value.atMinZoom).value;
  const busy = useComputed(() => store.view.location.value.busy).value;
  const alert = useComputed(() => packsFailed.value && packsProgress.value === null).value;
  return (
    <aside id="right-rail" class="right-rail" aria-label="Map tools">
      <button id="north-compass" class="north-compass glass" type="button" aria-label="Reset to north up" title="North up"><Glyph id="compass" width={22} height={22} /></button>
      {!offlineFixture && <>
        <button id="terrain-toggle" type="button" class="terrain-toggle rail-button glass" aria-label="View terrain in 3D" title="View terrain in 3D"
          aria-pressed="false" disabled={!mapReady || mapFailed}>3D</button>
        <button id="terrain-orbit" type="button" class="terrain-orbit rail-button glass" title="Drag to rotate and tilt · Tap to tilt"
          aria-label="Tilt map. Drag or use Shift and arrows to rotate and tilt" aria-keyshortcuts="Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown">
          <Glyph id="orbit" width={23} height={23} />
        </button>
      </>}
      <SiteSearch units={units} disabled={mapFailed} onPrepare={commands.prepareSiteSearch} onFind={commands.findSites} onMarks={commands.searchMarks} onLocate={commands.locateForSearch} onOpen={commands.openSite} />
      <button class="locate rail-button glass" type="button" aria-label="Go to current location" aria-busy={busy} disabled={busy || mapFailed} onClick={commands.locate}>
        <Glyph id="locate" width={21} height={21} />
      </button>
      <div class="map-zoom glass" role="group" aria-label="Map zoom">
        <button class="map-zoom-btn" type="button" aria-label="Zoom in" title="Zoom in (+)" aria-keyshortcuts="+ =" disabled={mapFailed || atMaxZoom} onClick={commands.zoomIn}><Glyph id="plus" width={18} height={18} /></button>
        <button class="map-zoom-btn" type="button" aria-label="Zoom out" title="Zoom out (−)" aria-keyshortcuts="-" disabled={mapFailed || atMinZoom} onClick={commands.zoomOut}><Glyph id="minus" width={18} height={18} /></button>
      </div>
      <button id="settings-open" type="button" class="rail-button settings-button glass" aria-haspopup="dialog" aria-busy={loading === 'settings' || undefined} aria-label="Settings" title="Settings" onClick={onSettings}>
        <Glyph id="settings" width={21} height={21} />
        {alert ? <span class="packs-badge" /> : null}
      </button>
      <button id="help-open" type="button" class="help-button rail-button glass" aria-haspopup="dialog" aria-expanded={help} aria-busy={loading === 'help' || undefined} aria-label="Help" aria-keyshortcuts="?" title="Help (?)" onClick={onHelp}>?</button>
    </aside>
  );
}

/** Top left, under the model chip: the route planner. */
function RouteButton({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const mapFailed = useComputed(() => store.view.forecast.value.mapFailed).value;
  return (
    <button id="route-button" type="button" class="rail-button route-button glass" aria-pressed={routeOpen.value} aria-label="Route planner" title="Plan a route (X)"
      aria-keyshortcuts="X" disabled={mapFailed} onClick={commands.toggleRoute}>
      <Glyph id="route-planner" width={21} height={21} />
    </button>
  );
}

/** Bottom left, at the left thumb: the bare terrain. */
function MapTools({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const peeking = useComputed(() => store.view.intent.value.peeking).value;
  const disabled = useComputed(() => controlsDisabled(store.view.forecast.value)).value;
  return <PeekButton peeking={peeking} disabled={disabled} onPeek={commands.setPeeking} />;
}

type WindRibbonView = typeof import('../features/point/point-wind-ribbon').PointWindRibbon;
type HourLoupeView = typeof import('./hour-loupe').HourLoupe;
type Route3DV1Component = typeof import('../features/route/route-3d-view').Route3DV1View;
type GuideComponent = typeof import('../features/guide/guide-view').GuideView;

/** Shared lazy stylesheet (`ui/key.css`) owned in one scope so Sheets, Guide, and Point Windgram never skip or cross-fail it. */
const loadKeyCss = () => importWithStyles(() => import('../ui/key.css'), 'key-css');

/** Loads a lazy full-screen view component on first demand, retrying failed stylesheets and clearing failure state. */
function useLazyView<T>(wanted: boolean, importer: () => Promise<T>, onFail: () => void): T | null {
  const [View, setView] = useState<T | null>(null);
  const pending = useRef<Promise<void> | null>(null);
  const importerRef = useRef(importer);
  importerRef.current = importer;
  const load = useCallback(() => pending.current ??= (async () => {
    const loaded = await importerRef.current();
    setView(() => loaded);
  })().catch(error => { pending.current = null; throw error; }), []);
  const waiting = wanted && !View;
  useLayoutEffect(() => {
    if (!waiting) return;
    let live = true;
    void load().catch(() => { if (live) onFail(); });
    return () => { live = false; };
  }, [waiting, load, onFail]);
  return View;
}

const loadGuideView = async (): Promise<GuideComponent> => {
  const [mod, css] = await Promise.allSettled([
    importWithStyles(async () => (await import('../features/guide/guide-view')).GuideView, 'guide'),
    loadKeyCss()
  ]);
  if (mod.status === 'rejected') throw mod.reason;
  if (css.status === 'rejected') throw css.reason;
  return mod.value;
};
const loadRoute3DV1View = (): Promise<Route3DV1Component> =>
  importWithStyles(async () => (await import('../features/route/route-3d-view')).Route3DV1View, 'route3d');

function useHourLoupe(pointOpen: boolean): HourLoupeView | null {
  const [Loupe, setLoupe] = useState<HourLoupeView | null>(null);
  useEffect(() => {
    if (!pointOpen || Loupe) return;
    let live = true;
    void importWithStyles(async () => (await import('./hour-loupe')).HourLoupe, 'hour-loupe')
      .then(comp => { if (live) setLoupe(() => comp); })
      .catch(() => {});
    return () => { live = false; };
  }, [pointOpen, Loupe]);
  return Loupe;
}

function usePointWindRibbon(pointOpen: boolean, wanted: boolean, onFail: () => void): WindRibbonView | null {
  const [Ribbon, setRibbon] = useState<WindRibbonView | null>(null);
  const pending = useRef<Promise<void> | null>(null);
  const load = useCallback(() => pending.current ??= (async () => {
    const PointWindRibbon = await importWithStyles(async () => (await import('../features/point/point-wind-ribbon')).PointWindRibbon, 'point-wind-ribbon');
    setRibbon(() => PointWindRibbon);
  })().catch(error => { pending.current = null; throw error; }), []);
  useEffect(() => {
    if (pointOpen && !Ribbon && !constrainedNetwork()) void load().catch(() => {});
  }, [pointOpen, Ribbon, load]);
  const waiting = wanted && !Ribbon;
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    void load().catch(() => { if (live) onFail(); });
    return () => { live = false; };
  }, [waiting, load, onFail]);
  return Ribbon;
}

/** The Place sheet: the point card as the glance and its Windgram, Sounding, Meteogram and Models as the charts, on one surface above the Clock. */
function PlaceSheet({ store, commands, onLayers, onSnowglobe }: { store: PreviewStore; commands: PreviewCommands; onLayers: () => void; onSnowglobe?: () => void }) {
  const open = useComputed(() => store.view.point.value.open).value;
  const expanded = useComputed(() => Boolean(store.view.point.value.expanded)).value;
  const full = useComputed(() => Boolean(store.view.point.value.full)).value;
  const windOpen = useComputed(() => Boolean(store.view.point.value.windOpen)).value;
  const failed = useComputed(() => Boolean(store.view.point.value.failed)).value;
  const outside = useComputed(() => Boolean(store.view.point.value.outside)).value;
  const pointViewMode = useComputed(() => store.view.point.value.expanded ? store.view.intent.value.pointViewMode : '3d').value;
  const sheetRef = useRef<HTMLElement>(null);
  const [quickWind, setQuickWind] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => { if (!expanded) setQuickWind(false); }, [expanded]);
  const toggle = () => { if (expanded) commands.collapsePoint?.(); else commands.pointAction('windgram'); };
  const ribbonWanted = Boolean(open && windOpen && !expanded && !failed && !outside);
  const quickRibbonWanted = Boolean(open && expanded && quickWind && !failed && !outside);
  const onRibbonFail = useCallback(() => {
    setQuickWind(false);
    commands.togglePointWind?.(false);
    commands.hint("Couldn't load: try again");
  }, [commands]);
  const Ribbon = usePointWindRibbon(open, ribbonWanted || quickRibbonWanted, onRibbonFail);
  const Loupe = useHourLoupe(open);
  const ribbonMounted = Boolean(Ribbon && ribbonWanted);
  const quickRibbonMounted = Boolean(Ribbon && quickRibbonWanted);
  const quickRef = useRef<HTMLDivElement>(null);
  const quickClosedAt = useRef(0);
  useEffect(() => {
    if (!quickRibbonMounted || !quickRef.current) return;
    return register(quickRef.current, () => { quickClosedAt.current = performance.now(); setQuickWind(false); });
  }, [quickRibbonMounted]);
  const bar = useRef<HTMLDivElement>(null), thumbLayer = useRef<HTMLDivElement>(null);
  // Keep latest state in a ref so the lazy-loaded sheetDrag closure never goes stale.
  const stateRef = useRef({ expanded, ribbonWanted });
  stateRef.current = { expanded, ribbonWanted };
  // Load thumb-switch and elastic sheetDrag apart from the entry bundle so firstForecast caps stay flat.
  useEffect(() => {
    let undoThumb: (() => void) | undefined, undoDrag: (() => void) | undefined, live = true;
    void import('./thumb-switch').then(({ thumbSwitches }) => {
      if (live && bar.current && thumbLayer.current) undoThumb = thumbSwitches(bar.current, thumbLayer.current);
    }).catch(() => { /* no strip: the pills stay plain taps */ });
    void import('./sheet-drag').then(({ attachSheetDrag }) => {
      if (!live || !sheetRef.current) return;
      undoDrag = attachSheetDrag(sheetRef.current, {
        handleSelector: '.sh-grip, .point-summary-head, .point-head-drag',
        scrollSelector: '.av-windgram-compare, .av-windgram-meteogram, .wg-sounding-chart',
        enabled: () => !(window.matchMedia('(min-width: 761px)').matches && !stateRef.current.expanded),
        canStepUp: () => !stateRef.current.expanded,
        canStepDown: () => true,
        requiresDeepPull: () => !stateRef.current.expanded && !stateRef.current.ribbonWanted,
        onStep: dir => {
          const cur = stateRef.current;
          if (dir === 'up') { if (!cur.expanded) commands.pointAction('windgram'); }
          else if (cur.expanded) commands.collapsePoint?.();
          else if (cur.ribbonWanted && commands.togglePointWind) commands.togglePointWind(false);
          else commands.closePoint();
        }
      });
    }).catch(() => { /* grip stays a tap fallback */ });
    return () => { live = false; undoThumb?.(); undoDrag?.(); clearTimeout(hoverTimer.current); };
  }, [commands]);
  return (
    <section ref={sheetRef} class="sh-place" aria-label="Place" hidden={!open} data-full={full ? '' : undefined}>
      <button type="button" class="sh-grip" aria-label={expanded ? 'Back to the summary' : 'Open the Windgram'} aria-expanded={expanded} onClick={toggle}>
        <i aria-hidden="true" />
      </button>
      <PointCard store={store} commands={commands} ribbonMounted={ribbonMounted} ribbonLoading={ribbonWanted && !Ribbon} onSnowglobe={onSnowglobe} />
      {ribbonMounted && Ribbon ? <Ribbon store={store} commands={commands} onClose={() => commands.togglePointWind?.(false)} /> : null}
      {quickRibbonMounted && Ribbon ? (
        <div ref={quickRef} class="sh-quick-wind" role="region" aria-label="Hourly wind quick glance">
          <Ribbon store={store} commands={commands} quick onClose={() => setQuickWind(false)} />
        </div>
      ) : null}
      <PointPanel store={store} commands={commands} />
      <div class="sh-place-bar" ref={bar} hidden={!expanded}>
        <button type="button" class="sh-quick-btn" aria-pressed={quickWind} aria-label="Hourly wind" title="Hourly wind"
          // Releasing chart capture over this button also fires pointerenter.
          onPointerMove={event => {
            if (event.pointerType === 'mouse' && !event.buttons && !quickWind) {
              hoverTimer.current ??= setTimeout(() => setQuickWind(true), HOVER_PEEK_MS);
            }
          }}
          onPointerLeave={() => { clearTimeout(hoverTimer.current); hoverTimer.current = undefined; }}
          onClick={() => { if (performance.now() - quickClosedAt.current < 250) return; setQuickWind(on => !on); }}>
          <Glyph id="wind" width={15} height={15} />
        </button>
        <div id="windgram-bar" class="windgram-bar" />
        <DayViewSwitch mode={pointViewMode} hidden={!expanded} onMode={commands.setPointViewMode} />
        <button type="button" class="sh-quick-btn sh-quick-layers" aria-label="Layers" title="Layers" onClick={onLayers}>
          <Glyph id="field" width={15} height={15} />
        </button>
      </div>
      <div class="thumb-layer" ref={thumbLayer} aria-hidden="true" />
      {Loupe ? <Loupe store={store} /> : null}
    </section>
  );
}

type Sheets = Pick<typeof import('./sheets'), 'HelpSheet' | 'KeySheet' | 'LayersSheet' | 'SettingsSheet'>;

/**
 * The sheets' code and styles, apart from the first forecast: fetched a moment after the forecast draws, so the sheets
 * open out of signal too, or at the first tap (`wanted`) if that comes sooner. A load that fails calls `onFail` when a
 * tap is waiting on it, and the next tap asks again.
 */
function useSheets(store: PreviewStore, wanted: boolean, onFail: () => void): Sheets | null {
  const [sheets, setSheets] = useState<Sheets | null>(null);
  const pending = useRef<Promise<void> | null>(null);
  const load = useCallback(() => pending.current ??= (async () => {
    const [mod, css] = await Promise.allSettled([
      importWithStyles(async () => {
        const { HelpSheet, KeySheet, LayersSheet, SettingsSheet } = await import('./sheets');
        return { HelpSheet, KeySheet, LayersSheet, SettingsSheet };
      }, 'sheets'),
      loadKeyCss()
    ]);
    if (mod.status === 'rejected') throw mod.reason;
    if (css.status === 'rejected') throw css.reason;
    setSheets(mod.value);
  })().catch(error => { pending.current = null; throw error; }), []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = effect(() => {
      if (timer === undefined && !constrainedNetwork() && (store.view.overlay.value.displayed || store.view.wind.value.displayed)) timer = setTimeout(() => void load().catch(() => {}), WARM_MS);
    });
    return () => { stop(); clearTimeout(timer); };
  }, [store, load]);
  const waiting = wanted && !sheets;
  useLayoutEffect(() => {
    if (!waiting) return;
    let live = true;
    void load().catch(() => { if (live) onFail(); });
    return () => { live = false; };
  }, [waiting, load, onFail]);
  return sheets;
}

/**
 * The page layout: each view reads its own slice of `store` and calls `commands`, and `App` itself reads none. Route and model top left, Search, locate and Settings top
 * right, peek at the left thumb, the wind column at the right thumb, and one bottom stack of Field dock, Place
 * sheet and Clock. The controllers find their hosts by the ids given here.
 */
export function App({ store, commands, services, Example }: Pick<PreviewApp, 'store' | 'commands' | 'services' | 'Example'>) {
  const [sheet, setSheet] = useState<SheetId | null>(null);
  const [guideOrigin, setGuideOrigin] = useState<'settings' | 'help'>('settings');
  const [versions, setVersions] = useState<readonly AppVersion[]>([]);
  const rootOpener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const snowglobe = useComputed(() => snowglobeOpen.value).value;
  const openSheet = useCallback((next: SheetId | null | ((now: SheetId | null) => SheetId | null)) => {
    setSheet(now => {
      const target = typeof next === 'function' ? next(now) : next;
      if (now === null && target !== null) rootOpener.current = document.activeElement as HTMLElement | null;
      return target;
    });
  }, []);
  const close = useCallback(() => openSheet(null), [openSheet]);
  const openGuideFrom = useCallback((origin: 'settings' | 'help') => {
    setGuideOrigin(origin);
    openSheet('guide');
  }, [openSheet]);
  useEffect(() => {
    if (wasOpen.current && sheet === null) {
      const opener = rootOpener.current;
      rootOpener.current = null;
      const active = document.activeElement;
      if (opener?.isConnected && (!active || active === document.body)) opener.focus({ preventScroll: true });
    }
    wasOpen.current = sheet !== null;
  }, [sheet]);
  const handleCloseSnowglobe = useCallback(() => { closeSnowglobe(); }, []);
  const openPointSnowglobe = useCallback(() => { openSnowglobe(); }, []);
  const fail = useCallback(() => { close(); commands.hint("Couldn't load: try again"); }, [close, commands]);
  const failGuide = useCallback(() => { openSheet(guideOrigin); commands.hint("Couldn't load: try again"); }, [openSheet, guideOrigin, commands]);
  const failSnowglobe = useCallback(() => { handleCloseSnowglobe(); commands.hint("Couldn't load: try again"); }, [handleCloseSnowglobe, commands]);
  const sheets = useSheets(store, sheet !== null && sheet !== 'guide', fail);
  const Guide = useLazyView(sheet === 'guide', loadGuideView, failGuide);
  const Route3DV1 = useLazyView(snowglobe, loadRoute3DV1View, failSnowglobe);
  const guideLoading = sheet === 'guide' && !Guide;
  const helpOpen = sheet === 'help' || (guideLoading && guideOrigin === 'help');
  const loading = guideLoading ? guideOrigin : sheets ? null : sheet;
  const dockLoading = loading === 'layers' || loading === 'key' || loading === 'clouds' || loading === 'rain' ? loading : null;
  const dock = <FieldDock store={store} commands={commands} loading={dockLoading} onLayers={() => openSheet('layers')} onKey={overlay => openSheet(overlay ?? 'key')} />;
  return (
    <>
      <button type="button" id="forecast-here" class="sr-only-focusable" aria-keyshortcuts="F" onClick={() => commands.forecastAtCenter()}>Forecast at map centre</button>
      <div id="map" class="map" />
      <header id="topbar" class="topbar"><div class="topbar-row"><ModelPicker store={store} commands={commands} /></div><RouteButton store={store} commands={commands} /></header>
      <TopRight store={store} commands={commands} help={helpOpen} loading={loading} onSettings={() => { openSheet('settings'); void loadVersions().then(setVersions); }} onHelp={() => openSheet(now => now === 'help' || (now === 'guide' && !Guide && guideOrigin === 'help') ? null : 'help')} />
      {snowglobe && Route3DV1 ? <Route3DV1 store={store} commands={commands} services={services} onClose={handleCloseSnowglobe} /> : null}
      <Bottom store={store}>
        <div class="sh-float">
          <MapTools store={store} commands={commands} />
          <Scale store={store} />
          <WindColumn store={store} commands={commands} />
        </div>
        <div id="map-dock" class="sh-stack">
          {dock}
          <PlaceSheet store={store} commands={commands} onLayers={() => openSheet('layers')} onSnowglobe={!offlineFixture ? openPointSnowglobe : undefined} />
          <footer id="clock-foot" class="sh-clock"><ClockRamp store={store} /><div id="clock" /></footer>
          <FrameStatus store={store} />
        </div>
      </Bottom>
      {sheets && sheet === 'layers' ? <sheets.LayersSheet store={store} commands={commands} onClose={close} onKey={() => openSheet('key')} /> : null}
      {sheets && (sheet === 'key' || sheet === 'clouds' || sheet === 'rain') ? <sheets.KeySheet store={store} commands={commands} overlay={sheet === 'key' ? undefined : sheet} onLayers={() => openSheet('layers')} onClose={close} /> : null}
      {sheets && (sheet === 'settings' || (guideLoading && guideOrigin === 'settings')) ? (
        <sheets.SettingsSheet store={store} commands={commands} versions={versions} onClose={close} onGuide={() => openGuideFrom('settings')} onHelp={() => openSheet('help')} guideLoading={guideLoading} />
      ) : null}
      {sheets && (sheet === 'help' || (guideLoading && guideOrigin === 'help')) ? (
        <sheets.HelpSheet onClose={close} onGuide={() => openGuideFrom('help')} guideLoading={guideLoading} />
      ) : null}
      {Guide && sheet === 'guide' ? <Guide store={store} onClose={close} onBack={() => openSheet(guideOrigin)} onHelp={() => openSheet('help')} backLabel={guideOrigin === 'help' ? 'Help' : 'Settings'} /> : null}
      <Toasts store={store} commands={commands}>{Example && <Example store={store} />}</Toasts>
      <Freshness store={store} />
      <div id="route-host" />
      <div id="packs-host" />
    </>
  );
}
