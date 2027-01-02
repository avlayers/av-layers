import { routeOpen } from '../app/exclusive-panels';
import { loadVersions, type AppVersion } from '@av/versions';
import { createRef, render, type RefObject, type ComponentChildren, type ComponentProps } from 'preact';
import { effect, useComputed } from '@preact/signals';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { PreviewApp } from '../app/create-preview-app';
import { packsFailed, packsProgress } from '../app/pack-wiring';
import type { PreviewCommands } from '../app/preview-commands';
import { offlineFixture } from '../app/services';
import { closeSnowglobe, openSnowglobe, snowglobeOpen } from '../app/snowglobe-state';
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
import { pointWindVisible, type PreviewView } from '../stores/app-store';
import { useSelect } from '../stores/use-select';
import { Guard } from '../ui/guard';
import { useLazyView } from '../ui/use-lazy-view';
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
  const shortcuts = { help: createRef<() => void>(), search: createRef<() => void>() };
  render(<App view={app.store.view} commands={app.commands} services={app.services} Example={app.Example} shortcuts={shortcuts} />, root);
  return {
    openHelp: () => shortcuts.help.current?.(),
    openSearch: () => shortcuts.search.current?.(),
    unmount: () => render(null, root)
  };
}

/** The run's freshness for screen readers; its own component, so a notices change re-renders only this line. */
function Freshness({ notices }: { notices: PreviewView['notices'] }) {
  const freshness = useComputed(() => notices.value.freshness).value;
  return <p id="freshness" class="sr-only">{freshness}</p>;
}

/** The map's scale bar. */
function Scale({ notices }: { notices: PreviewView['notices'] }) {
  const scaleWidth = useComputed(() => notices.value.scaleWidth).value;
  const scaleText = useComputed(() => notices.value.scaleText).value;
  return <p class="distance-scale" aria-label="Map scale" style={{ '--scale-width': `${scaleWidth}px` }}>{scaleText}</p>;
}

/** What the map draws, for screen readers. */
function FrameStatus({ view }: { view: Pick<PreviewView, 'forecast' | 'intent' | 'overlay' | 'notices'> }) {
  return <p id="frame-status" class="sr-only" role="status" aria-live="polite" data-quality={view.overlay.value.quality ?? 'none'}>{overlayStatus(view)}</p>;
}

/** The bottom of the screen, which knows whether a place is open; its children come from `App`, so a point update redraws none of them here. */
function Bottom({ point, children }: { point: PreviewView['point']; children: ComponentChildren }) {
  const place = useComputed(() => {
    const { open, expanded } = point.value;
    return open ? expanded ? 'detail' : 'glance' : undefined;
  }).value;
  return <div id="map-controls" class="map-controls sh-bottom" data-place={place}>{children}</div>;
}

type SheetId = 'layers' | 'key' | 'clouds' | 'rain' | 'settings' | 'help';
type OpenSheet = SheetId | { guideFrom: 'settings' | 'help' } | null;
/** How long after the first forecast draws the sheets' code is fetched. */
const WARM_MS = 1500;

/**
 * Top-right controls. Keyboard shortcuts and buttons share the same actions.
 */
function TopRight({ view, commands, help, loading, onSettings, onHelp, shortcuts }: {
  shortcuts?: AppProps['shortcuts'];
  view: Pick<PreviewView, 'intent' | 'forecast' | 'location'>;
  commands: Pick<PreviewCommands, 'prepareSiteSearch' | 'findSites' | 'searchMarks' | 'locateForSearch' | 'openSite' | 'locate' | 'zoomIn' | 'zoomOut'>;
  help: boolean; loading: SheetId | null; onSettings: () => void; onHelp: () => void;
}) {
  useImperativeHandle(shortcuts?.help ?? null, () => onHelp, [onHelp]);
  const units = useComputed(() => view.intent.value.units).value;
  const mapReady = useComputed(() => view.forecast.value.mapReady).value;
  const mapFailed = useComputed(() => view.forecast.value.mapFailed).value;
  const atMaxZoom = useComputed(() => view.forecast.value.atMaxZoom).value;
  const atMinZoom = useComputed(() => view.forecast.value.atMinZoom).value;
  const busy = useComputed(() => view.location.value.busy).value;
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
      <SiteSearch openRef={shortcuts?.search} units={units} disabled={mapFailed} onPrepare={commands.prepareSiteSearch} onFind={commands.findSites} onMarks={commands.searchMarks} onLocate={commands.locateForSearch} onOpen={commands.openSite} />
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
function RouteButton({ forecast, onToggle }: { forecast: PreviewView['forecast']; onToggle: () => void }) {
  const mapFailed = useComputed(() => forecast.value.mapFailed).value;
  return (
    <button id="route-button" type="button" class="rail-button route-button glass" aria-pressed={routeOpen.value} aria-label="Route planner" title="Plan a route (X)"
      aria-keyshortcuts="X" disabled={mapFailed} onClick={onToggle}>
      <Glyph id="route-planner" width={21} height={21} />
    </button>
  );
}

/** Bottom left, at the left thumb: the bare terrain. */
function MapTools({ view, onPeek }: { view: Pick<PreviewView, 'intent' | 'forecast'>; onPeek: PreviewCommands['setPeeking'] }) {
  const peeking = useComputed(() => view.intent.value.peeking).value;
  const disabled = useComputed(() => controlsDisabled(view.forecast.value)).value;
  return <PeekButton peeking={peeking} disabled={disabled} onPeek={onPeek} />;
}

type Sheets = Pick<typeof import('./sheets'), 'HelpSheet' | 'KeySheet' | 'LayersSheet' | 'SettingsSheet'>;

/** Both the Guide and the sheets need the shared key. Wait for all failed styles before a retry. */
async function withKeyCss<T>(part: Promise<T>): Promise<T> {
  const [mod, css] = await Promise.allSettled([part, importWithStyles(() => import('../ui/key.css'), 'key-css')]);
  if (mod.status === 'rejected') throw mod.reason;
  if (css.status === 'rejected') throw css.reason;
  return mod.value;
}

const loadSheets = (): Promise<Sheets> => withKeyCss(importWithStyles(async () => {
  const { HelpSheet, KeySheet, LayersSheet, SettingsSheet } = await import('./sheets');
  return { HelpSheet, KeySheet, LayersSheet, SettingsSheet };
}, 'sheets'));
const loadGuideView = () => withKeyCss(importWithStyles(async () => (await import('../features/guide/guide-view')).GuideView, 'guide'));
const loadRoute3DV1View = () => importWithStyles(async () => (await import('../features/route/route-3d-view')).Route3DV1View, 'route3d');
const loadRibbon = () => importWithStyles(async () => (await import('../features/point/point-wind-ribbon')).PointWindRibbon, 'point-wind-ribbon');
const loadLoupe = () => importWithStyles(async () => (await import('./hour-loupe')).HourLoupe, 'hour-loupe');

type PlaceCommands = ComponentProps<typeof PointCard>['commands'] & ComponentProps<typeof PointPanel>['commands']
  & Pick<PreviewCommands, 'setPointViewMode' | 'selectPointPanel' | 'selectFrameId' | 'setWind'>;

/** The Place sheet: the point card as the glance and its Windgram, Sounding, Meteogram and Models as the charts, on one surface above the Clock. */
function PlaceSheet({ view, commands, onLayers, onSnowglobe }: {
  readonly view: Pick<PreviewView, 'forecast' | 'intent' | 'point' | 'ridgeMps'>;
  readonly commands: PlaceCommands;
  readonly onLayers: () => void;
  readonly onSnowglobe?: () => void;
}) {
  const { open, expanded, full, ribbonWanted, quickAvailable, pointViewMode } = useSelect(() => {
    const point = view.point.value;
    return {
      open: point.open, expanded: Boolean(point.expanded), full: Boolean(point.full),
      ribbonWanted: pointWindVisible(point),
      quickAvailable: point.open && point.expanded && !point.failed && !point.outside,
      pointViewMode: point.expanded ? view.intent.value.pointViewMode : '3d' as const
    };
  });
  const sheetRef = useRef<HTMLElement>(null);
  const [quickWind, setQuickWind] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopHover = useCallback(() => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = undefined;
  }, []);
  useLayoutEffect(() => {
    if (!quickAvailable) setQuickWind(false);
    return stopHover;
  }, [quickAvailable, stopHover]);
  const toggle = () => { if (expanded) commands.collapsePoint?.(); else commands.pointAction('windgram'); };
  const quickRibbonWanted = Boolean(quickAvailable && quickWind);
  const onRibbonFail = useCallback(() => {
    setQuickWind(false);
    commands.togglePointWind?.(false);
    commands.hint("Couldn't load: try again");
  }, [commands]);
  const [Ribbon, preloadRibbon] = useLazyView(ribbonWanted || quickRibbonWanted, loadRibbon, onRibbonFail);
  const [Loupe] = useLazyView(open, loadLoupe);
  useEffect(() => {
    if (open && !Ribbon && !constrainedNetwork()) void preloadRibbon().catch(() => {});
  }, [open, Ribbon, preloadRibbon]);
  const ribbonMounted = Boolean(Ribbon && ribbonWanted);
  const quickRibbonMounted = Boolean(Ribbon && quickRibbonWanted);
  const quickRef = useRef<HTMLDivElement>(null);
  const quickClosedAt = useRef(-Infinity);
  useEffect(() => {
    if (!quickRibbonMounted || !quickRef.current) return;
    return register(quickRef.current, () => { quickClosedAt.current = performance.now(); setQuickWind(false); });
  }, [quickRibbonMounted]);
  const bar = useRef<HTMLDivElement>(null), thumbLayer = useRef<HTMLDivElement>(null);
  // Load thumb-switch and elastic sheetDrag apart from the entry bundle so firstForecast caps stay flat.
  useEffect(() => {
    let undoThumb: (() => void) | undefined, undoDrag: (() => void) | undefined, live = true;
    void import('./thumb-switch').then(({ thumbSwitches }) => {
      if (live && bar.current && thumbLayer.current) undoThumb = thumbSwitches(bar.current, thumbLayer.current, choice => {
        if (!view.point.peek().expanded) return false;
        if (choice !== '1d' && choice !== '3d') return commands.selectPointPanel(choice);
        commands.setPointViewMode?.(choice);
        return view.intent.peek().pointViewMode === choice;
      });
    }).catch(() => { /* no strip: the pills stay plain taps */ });
    void import('./sheet-drag').then(({ attachSheetDrag }) => {
      if (!live || !sheetRef.current) return;
      undoDrag = attachSheetDrag(sheetRef.current, {
        handleSelector: '.sh-grip, .point-summary-head, .point-head-drag',
        scrollSelector: '.av-windgram-compare, .av-windgram-meteogram, .wg-sounding-chart',
        enabled: () => !window.matchMedia('(min-width: 761px)').matches || Boolean(view.point.peek().expanded),
        canStepUp: () => !view.point.peek().expanded,
        canStepDown: () => true,
        requiresDeepPull: () => {
          const point = view.point.peek();
          return !point.expanded && !pointWindVisible(point);
        },
        onStep: dir => {
          const point = view.point.peek();
          if (dir === 'up') { if (!point.expanded) commands.pointAction('windgram'); }
          else if (point.expanded) commands.collapsePoint?.();
          else if (pointWindVisible(point) && commands.togglePointWind) commands.togglePointWind(false);
          else commands.closePoint();
        }
      });
    }).catch(() => { /* grip stays a tap fallback */ });
    return () => { live = false; undoThumb?.(); undoDrag?.(); };
  }, [commands, view.point, view.intent]);
  return (
    <section ref={sheetRef} class="sh-place" aria-label="Place" hidden={!open} data-full={full ? '' : undefined}>
      <button type="button" class="sh-grip" aria-label={expanded ? 'Back to the summary' : 'Open the Windgram'} aria-expanded={expanded} onClick={toggle}>
        <i aria-hidden="true" />
      </button>
      <Guard><PointCard view={view} commands={commands} ribbonMounted={ribbonMounted} ribbonLoading={ribbonWanted && !Ribbon} onSnowglobe={onSnowglobe} /></Guard>
      {ribbonMounted && Ribbon ? <Guard onFail={onRibbonFail}><Ribbon view={view} commands={commands} onClose={() => commands.togglePointWind?.(false)} /></Guard> : null}
      {quickRibbonMounted && Ribbon ? (
        <div ref={quickRef} class="sh-quick-wind" role="region" aria-label="Hourly wind quick glance">
          <Guard onFail={onRibbonFail}><Ribbon view={view} commands={commands} quick onClose={() => setQuickWind(false)} /></Guard>
        </div>
      ) : null}
      <Guard><PointPanel view={view} commands={commands} /></Guard>
      <div class="sh-place-bar" ref={bar} hidden={!expanded}>
        <button type="button" class="sh-quick-btn" aria-pressed={quickWind} aria-label="Hourly wind" title="Hourly wind"
          // Releasing chart capture over this button also fires pointerenter.
          onPointerMove={event => {
            if (quickAvailable && event.pointerType === 'mouse' && !event.buttons && !quickWind) {
              hoverTimer.current ??= setTimeout(() => setQuickWind(true), HOVER_PEEK_MS);
            }
          }}
          onPointerLeave={stopHover}
          onClick={() => { stopHover(); if (quickAvailable && performance.now() - quickClosedAt.current >= 250) setQuickWind(on => !on); }}>
          <Glyph id="wind" width={15} height={15} />
        </button>
        <div id="windgram-bar" class="windgram-bar" />
        <DayViewSwitch mode={pointViewMode} hidden={!expanded} onMode={commands.setPointViewMode} />
        <button type="button" class="sh-quick-btn sh-quick-layers" aria-label="Layers" title="Layers" onClick={onLayers}>
          <Glyph id="field" width={15} height={15} />
        </button>
      </div>
      <div class="thumb-layer" ref={thumbLayer} aria-hidden="true" />
      {Loupe ? <Guard onFail={() => {}}><Loupe view={view} /></Guard> : null}
    </section>
  );
}

/** Warm the sheets once the map has drawn its first forecast. Idle preloading never reports a failure to the pilot. */
function useSheets(view: Pick<PreviewView, 'overlay' | 'wind'>, wanted: boolean, onFail: () => void) {
  const [sheets, preload] = useLazyView(wanted, loadSheets, onFail);
  useEffect(() => {
    if (sheets || constrainedNetwork()) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = effect(() => {
      if (timer === undefined && (view.overlay.value.displayed || view.wind.value.displayed)) {
        timer = setTimeout(() => void preload().catch(() => {}), WARM_MS);
      }
    });
    return () => { stop(); clearTimeout(timer); };
  }, [view, sheets, preload]);
  return sheets;
}

interface AppProps {
  readonly shortcuts?: { help: RefObject<() => void>; search: RefObject<() => void> };
  readonly view: PreviewView;
  readonly commands: PreviewCommands;
  readonly services?: Pick<NonNullable<PreviewApp['services']>, 'sites'>;
  readonly Example?: PreviewApp['Example'];
}

/**
 * The page layout: each view reads its own signals and requests changes through `commands`. Route and model top left, Search, locate and Settings top
 * right, peek at the left thumb, the wind column at the right thumb, and one bottom stack of Field dock, Place
 * sheet and Clock. The controllers find their hosts by the ids given here.
 */
export function App({ view, commands, services, Example, shortcuts }: AppProps) {
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [versions, setVersions] = useState<readonly AppVersion[]>([]);
  const rootOpener = useRef<HTMLElement | null>(null);
  const snowglobe = snowglobeOpen.value;
  const guideOrigin = sheet && typeof sheet === 'object' ? sheet.guideFrom : null;
  const openSheet = (next: SheetId) => {
    const active = document.activeElement;
    if (!sheet && active instanceof HTMLElement) rootOpener.current = active;
    setSheet(next);
  };
  const close = useCallback(() => setSheet(null), []);
  useEffect(() => {
    if (sheet !== null) return;
    const opener = rootOpener.current;
    rootOpener.current = null;
    const active = document.activeElement;
    if (opener?.isConnected && (!active || active === document.body)) opener.focus({ preventScroll: true });
  }, [sheet]);
  const fail = useCallback(() => { close(); commands.hint("Couldn't load: try again"); }, [close, commands]);
  const failGuide = useCallback(() => { setSheet(guideOrigin); commands.hint("Couldn't load: try again"); }, [guideOrigin, commands]);
  const closeViewer = useCallback(() => closeSnowglobe(), []);
  const failSnowglobe = useCallback(() => { closeViewer(); commands.hint("Couldn't load: try again"); }, [closeViewer, commands]);
  const sheets = useSheets(view, typeof sheet === 'string', fail);
  // Escape and Back cancel the pending sheet. Pointer input stays on the page until the dialog mounts.
  useLayoutEffect(() => {
    if (!sheets && typeof sheet === 'string') return register(document.body, close);
  }, [sheets, sheet, close]);
  const [Guide] = useLazyView(guideOrigin !== null, loadGuideView, failGuide);
  const [Route3DV1] = useLazyView(snowglobe, loadRoute3DV1View, failSnowglobe);
  const guideLoading = guideOrigin !== null && !Guide;
  const helpOpen = sheet === 'help' || (guideLoading && guideOrigin === 'help');
  const settingsOpen = sheet === 'settings' || (guideLoading && guideOrigin === 'settings');
  useEffect(() => {
    if (!settingsOpen) return;
    let live = true;
    void loadVersions().then(next => { if (live) setVersions(next); });
    return () => { live = false; };
  }, [settingsOpen]);
  const loading = guideLoading ? guideOrigin : !sheets && typeof sheet === 'string' ? sheet : null;
  const dockLoading = loading === 'layers' || loading === 'key' || loading === 'clouds' || loading === 'rain' ? loading : null;
  const dock = <FieldDock view={view} commands={commands} loading={dockLoading} onLayers={() => openSheet('layers')} onKey={overlay => openSheet(overlay ?? 'key')} />;
  return (
    <>
      <button type="button" id="forecast-here" class="sr-only-focusable" aria-keyshortcuts="F" onClick={() => commands.forecastAtCenter()}>Forecast at map centre</button>
      <div id="map" class="map" />
      <header id="topbar" class="topbar"><div class="topbar-row"><ModelPicker view={view} commands={commands} /></div><RouteButton forecast={view.forecast} onToggle={commands.toggleRoute} /></header>
      <TopRight shortcuts={shortcuts} view={view} commands={commands} help={helpOpen} loading={loading} onSettings={() => openSheet('settings')} onHelp={helpOpen ? close : () => openSheet('help')} />
      <Guard onFail={failSnowglobe}>{snowglobe && Route3DV1 ? <Route3DV1 view={view} commands={commands} services={services} onClose={closeViewer} /> : null}</Guard>
      <Bottom point={view.point}>
        <div class="sh-float">
          <MapTools view={view} onPeek={commands.setPeeking} />
          <Scale notices={view.notices} />
          <WindColumn view={view} commands={commands} />
        </div>
        <div id="map-dock" class="sh-stack">
          {dock}
          <PlaceSheet view={view} commands={commands} onLayers={() => openSheet('layers')} onSnowglobe={!offlineFixture ? openSnowglobe : undefined} />
          <footer id="clock-foot" class="sh-clock"><ClockRamp view={view} /><div id="clock" /></footer>
          <FrameStatus view={view} />
        </div>
      </Bottom>
      <Guard onFail={fail}>{sheets && sheet === 'layers' ? <sheets.LayersSheet view={view} commands={commands} onClose={close} onKey={() => openSheet('key')} /> : null}</Guard>
      <Guard onFail={fail}>
        {sheets && (sheet === 'key' || sheet === 'clouds' || sheet === 'rain') ? <sheets.KeySheet view={view} commands={commands} overlay={sheet === 'key' ? undefined : sheet} onLayers={() => openSheet('layers')} onClose={close} /> : null}
      </Guard>
      <Guard onFail={fail}>
        {sheets && settingsOpen ? (
          <sheets.SettingsSheet view={view} commands={commands} versions={versions} onClose={close} onGuide={() => setSheet({ guideFrom: 'settings' })} onHelp={() => openSheet('help')} guideLoading={guideLoading} />
        ) : null}
      </Guard>
      <Guard onFail={fail}>{sheets && helpOpen ? <sheets.HelpSheet onClose={close} onGuide={() => setSheet({ guideFrom: 'help' })} guideLoading={guideLoading} /> : null}</Guard>
      <Guard onFail={failGuide}>{Guide && guideOrigin ? <Guide view={view} onClose={close} onBack={() => openSheet(guideOrigin)} onHelp={() => openSheet('help')} backLabel={guideOrigin === 'help' ? 'Help' : 'Settings'} /> : null}</Guard>
      <Toasts view={view} commands={commands}>{Example && <Example view={view} />}</Toasts>
      <Freshness notices={view.notices} />
      <div id="route-host" />
      <div id="packs-host" />
    </>
  );
}
