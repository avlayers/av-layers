import { MODEL_OPTIONS } from '@av/contracts/model-options';
import type { DisplayUnits } from '@av/client';
import type { WindgramTheme } from '@av/windgram';
import type { ChartKeyKind } from '@av/windgram/guide-examples';
import { useComputed } from '@preact/signals';
import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { register, trapModalFocus } from '../../app/dismiss-stack';
import { importWithStyles } from '../../platform/import-with-styles';
import { TOUCH_MEDIA } from '../../platform/layout';
import { online } from '../../platform/network';
import type { PreviewStore } from '../../stores/app-store';
import { Glyph } from '../../ui/glyphs';
import { formatModelResolutionKm, modelRegionSubtitle } from '../controls/topbar-model';
import { effectiveMapTheme } from '../map/basemap';
import {
  accuracySummary,
  CLOCK_ROWS,
  CLOUD_VALIDATION,
  CONTROL_SECTIONS,
  GUIDE_COPY,
  GUIDE_TABS,
  launchMarkerRows,
  mapFieldRows,
  mapOverlayRows,
  pointSymbolRows,
  SKY_SYMBOL_GROUPS,
  UNRESOLVED_RISKS,
  windControlRows,
  type GuideRow,
  type GuideTab
} from './guide-content';
import { GuideExamplesTab, loadGuideExamples, peekGuideExamples, type GuideExamplesMod } from './guide-examples';
import {
  AirspaceOverlayChips,
  ClockVisual,
  fieldRampCss,
  LaunchMarkerIcon,
  MapHatchChips,
  OverlayVisual,
  PointSymbolVisual,
  SampleWindRose,
  SkyIconGrid
} from './guide-visuals';
import './guide.css';

interface GuideProps {
  readonly store: PreviewStore;
  readonly onClose: () => void;
  readonly onBack: () => void;
  readonly onHelp: () => void;
  readonly backLabel?: string;
}

function Row({ visual, row, compact, extra }: {
  readonly visual: ComponentChildren;
  readonly row: GuideRow;
  readonly compact?: boolean;
  readonly extra?: ComponentChildren;
}) {
  return (
    <div class="gd-row" data-compact={compact ? '' : undefined}>
      <div class="gd-visual">{visual}</div>
      <div class="gd-copy">
        <div class="gd-row-head">
          <span class="gd-row-title">{row.title}</span>
          {row.badge ? <span class="exp-badge">{row.badge}</span> : null}
        </div>
        <p class="gd-body-text">{row.body}</p>
        {row.detail ? <p class="gd-detail">{row.detail}</p> : null}
        {extra}
      </div>
    </div>
  );
}

/** Renders an above-the-fold chart key or barb scale directly from the already-loaded `guide-examples` module. */
function BaseChartKey({ mod, kind, units, theme, southern, onPainted }: {
  readonly mod: GuideExamplesMod;
  readonly kind: Extract<ChartKeyKind, 'windgram' | 'barbs'>;
  readonly units: DisplayUnits;
  readonly theme: WindgramTheme;
  readonly southern: boolean;
  readonly onPainted?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onPaintedRef = useRef(onPainted);
  onPaintedRef.current = onPainted;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ac = new AbortController();
    void mod.mountChartKey(host, kind, units, theme, southern, {
      idPrefix: `gd-${kind}-key`,
      semantics: { precipitation: null, gust: null },
      signal: ac.signal
    }).then(() => { if (!ac.signal.aborted) onPaintedRef.current?.(); });
    return () => { ac.abort(); };
  }, [kind, mod, southern, theme, units]);

  return (
    <div class="gd-key-wrap">
      <div ref={hostRef} class={kind === 'barbs' ? 'gd-barbs-host' : 'gd-key'} data-wg-theme={theme} />
    </div>
  );
}

/** Viewport-deferred Sounding or Meteogram chart key loaded under its own stylesheet scope with Retry recovery. */
function DeferredChartKey({ mod, kind, units, theme, southern, enabled, scrollRootRef, onRestoreFocus }: {
  readonly mod: GuideExamplesMod;
  readonly kind: Extract<ChartKeyKind, 'sounding' | 'meteogram'>;
  readonly units: DisplayUnits;
  readonly theme: WindgramTheme;
  readonly southern: boolean;
  readonly enabled: boolean;
  readonly scrollRootRef: RefObject<HTMLDivElement>;
  readonly onRestoreFocus: () => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver !== 'function');
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const [retryCount, setRetryCount] = useState(0);
  const isOnline = online.value;

  useEffect(() => {
    if (!enabled || visible) return;
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver !== 'function') { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { root: scrollRootRef.current ?? null, rootMargin: '160px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled, scrollRootRef, visible]);

  useEffect(() => {
    if (!enabled || !visible) return;
    const host = hostRef.current;
    if (!host) return;
    const ac = new AbortController();
    setStatus('loading');
    void importWithStyles(
      () => mod.mountChartKey(host, kind, units, theme, southern, {
        idPrefix: `gd-${kind}-key`,
        semantics: { precipitation: null, gust: null },
        signal: ac.signal
      }),
      kind
    )
      .then(() => { if (!ac.signal.aborted) setStatus('ready'); })
      .catch(() => { if (!ac.signal.aborted) setStatus('failed'); });
    return () => { ac.abort(); };
  }, [enabled, kind, mod, retryCount, southern, theme, units, visible]);

  const busy = enabled && visible && status === 'loading';
  return (
    <div ref={wrapRef} class="gd-key-wrap" aria-busy={busy || undefined}>
      <div ref={hostRef} class="gd-key" data-wg-theme={theme} hidden={status !== 'ready'} />
      {busy ? <p class="gd-key-state" role="status">Loading key…</p> : null}
      {status === 'failed' ? (
        <div class="gd-key-state" role="status">
          <p>{isOnline ? 'Could not load key' : 'Key unavailable offline'}</p>
          <button
            type="button"
            class="gd-retry-btn"
            onClick={() => {
              onRestoreFocus();
              setRetryCount(n => n + 1);
            }}
          >
            <Glyph id="retry" width={16} height={16} />Retry
          </button>
        </div>
      ) : null}
    </div>
  );
}

function WindgramTab({ units, wgTheme, southern, scrollRootRef, onRestoreFocus }: {
  readonly units: DisplayUnits;
  readonly wgTheme: WindgramTheme;
  readonly southern: boolean;
  readonly scrollRootRef: RefObject<HTMLDivElement>;
  readonly onRestoreFocus: () => void;
}) {
  const [baseMod, setBaseMod] = useState<GuideExamplesMod | null>(() => peekGuideExamples());
  const [baseStatus, setBaseStatus] = useState<'loading' | 'ready' | 'failed'>(() => peekGuideExamples() ? 'ready' : 'loading');
  const [baseRetry, setBaseRetry] = useState(0);
  // Wait until the tall above-the-fold Windgram key paints before observing Sounding/Meteogram below the fold.
  const [basePainted, setBasePainted] = useState(false);
  const isOnline = online.value;

  useEffect(() => {
    const warm = peekGuideExamples();
    if (warm) {
      setBaseMod(warm);
      setBaseStatus('ready');
      return;
    }
    let live = true;
    setBaseStatus('loading');
    void loadGuideExamples()
      .then(loaded => {
        if (live) {
          setBaseMod(loaded);
          setBaseStatus('ready');
        }
      })
      .catch(() => { if (live) setBaseStatus('failed'); });
    return () => { live = false; };
  }, [baseRetry]);

  if (baseStatus === 'failed') {
    return (
      <div class="gd-state" role="status">
        <p>{isOnline ? 'Could not load keys' : 'Keys unavailable offline'}</p>
        <button
          type="button"
          class="gd-retry-btn"
          onClick={() => {
            onRestoreFocus();
            setBaseRetry(n => n + 1);
          }}
        >
          <Glyph id="retry" width={16} height={16} />Retry
        </button>
      </div>
    );
  }

  if (baseStatus !== 'ready' || !baseMod) {
    return <p class="gd-state" role="status">Loading chart keys…</p>;
  }

  return (
    <div class="gd-stack">
      <section class="gd-section">
        <h3>Windgram</h3>
        <BaseChartKey mod={baseMod} kind="windgram" units={units} theme={wgTheme} southern={southern} onPainted={() => setBasePainted(true)} />
      </section>
      <section class="gd-section">
        <h3>Wind barbs</h3>
        <p class="gd-note">{GUIDE_COPY.barbNote}</p>
        <BaseChartKey mod={baseMod} kind="barbs" units={units} theme={wgTheme} southern={southern} />
      </section>
      <section class="gd-section">
        <h3>Sounding (Skew-T)</h3>
        <DeferredChartKey mod={baseMod} kind="sounding" units={units} theme={wgTheme} southern={southern} enabled={basePainted} scrollRootRef={scrollRootRef} onRestoreFocus={onRestoreFocus} />
      </section>
      <section class="gd-section">
        <h3>Meteogram</h3>
        <DeferredChartKey mod={baseMod} kind="meteogram" units={units} theme={wgTheme} southern={southern} enabled={basePainted} scrollRootRef={scrollRootRef} onRestoreFocus={onRestoreFocus} />
      </section>
    </div>
  );
}

function SymbolsTab({ units, mapTheme }: { readonly units: DisplayUnits; readonly mapTheme: ReturnType<typeof effectiveMapTheme> }) {
  const launches = launchMarkerRows(units);
  const points = pointSymbolRows(units);
  return (
    <div class="gd-stack">
      <section class="gd-section">
        <h3>Launch markers</h3>
        <div class="gd-list">
          {launches.map(row => <Row key={row.id} row={row} visual={<LaunchMarkerIcon id={row.id} theme={mapTheme} />} compact />)}
        </div>
      </section>
      <section class="gd-section">
        <h3>Wind rose</h3>
        <div class="gd-list">
          <Row
            row={{ id: 'rose', title: GUIDE_COPY.windRoseTitle, body: GUIDE_COPY.windRoseBody, detail: GUIDE_COPY.windRoseDetail }}
            visual={<SampleWindRose units={units} />}
          />
        </div>
      </section>
      <section class="gd-section">
        <h3>Ratings and hazards</h3>
        <div class="gd-list">
          {points.map(row => <Row key={row.id} row={row} visual={<PointSymbolVisual id={row.id} />} />)}
        </div>
      </section>
      <section class="gd-section">
        <h3>Weather icons</h3>
        {SKY_SYMBOL_GROUPS.map(([title, skies]) => (
          <div key={title} class="gd-sky-group">
            <h4>{title}</h4>
            <SkyIconGrid skies={skies} />
          </div>
        ))}
      </section>
      <section class="gd-section">
        <h3>Clock, Glide, and Route</h3>
        <div class="gd-list">
          {CLOCK_ROWS.map(row => <Row key={row.id} row={row} visual={<ClockVisual id={row.id} theme={mapTheme} />} />)}
        </div>
      </section>
    </div>
  );
}

function MapTab({ units, mapTheme }: {
  readonly units: DisplayUnits;
  readonly mapTheme: ReturnType<typeof effectiveMapTheme>;
}) {
  const fields = mapFieldRows(units);
  const overlays = mapOverlayRows(units);
  const controls = windControlRows(units);
  return (
    <div class="gd-stack">
      <section class="gd-section">
        <h3>Fields</h3>
        <div class="gd-list">
          {fields.map(row => (
            <Row
              key={row.id}
              row={row}
              visual={<span class="gd-ramp" style={{ '--swatch-bg': fieldRampCss(row.field, mapTheme) }} aria-hidden="true" />}
            />
          ))}
        </div>
        <MapHatchChips theme={mapTheme} units={units} />
      </section>
      <section class="gd-section">
        <h3>Overlays</h3>
        <div class="gd-list">
          {overlays.map(row => (
            <Row
              key={row.id}
              row={row}
              visual={<OverlayVisual id={row.id} theme={mapTheme} />}
              extra={row.id === 'airspace' ? <AirspaceOverlayChips theme={mapTheme} /> : undefined}
            />
          ))}
        </div>
      </section>
      <section class="gd-section">
        <h3>Wind and 3D</h3>
        <div class="gd-list">
          {controls.map(row => (
            <Row
              key={row.id}
              row={row}
              visual={<span class="gd-glyph-chip" aria-hidden="true"><Glyph id={row.id === 'wind-style' ? 'wind-hybrid' : row.id === 'wind-column' ? 'tol' : 'terrain'} width={20} height={20} /></span>}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

function AccuracyTab({ units }: { readonly units: DisplayUnits }) {
  const copy = accuracySummary(units);
  return (
    <div class="gd-stack">
      <section class="gd-section">
        <h3>Models</h3>
        <div class="gd-models">
          {MODEL_OPTIONS.map(model => (
            <div key={model.modelId} class="gd-model-row">
              <span class="gd-model-res">{formatModelResolutionKm(model.modelId)}</span>
              <span class="gd-model-meta">
                <strong>{model.label}</strong>
                <span>{modelRegionSubtitle(model.modelId)}</span>
              </span>
            </div>
          ))}
        </div>
        <p class="gd-note">{copy.gridNote}</p>
      </section>
      <section class="gd-section">
        <h3>Clouds</h3>
        <p class="gd-note">{copy.cloudLead}</p>
        <div class="gd-bars" role="list" aria-label="Observed cloud share by forecast tier">
          {CLOUD_VALIDATION.map(([tier, pct]) => (
            <div key={tier} class="gd-bar-row" role="listitem">
              <span class="gd-bar-tier">{tier}</span>
              <span class="gd-bar-track" aria-hidden="true"><i class="gd-bar-fill" style={{ '--share': `${pct}%` }} /></span>
              <span class="gd-bar-pct">{pct}%</span>
            </div>
          ))}
        </div>
      </section>
      <section class="gd-section">
        <h3>Cloud base</h3>
        <p class="gd-body-text">{copy.cloudBase}</p>
      </section>
      <section class="gd-section">
        <h3>Storms</h3>
        <p class="gd-body-text">{copy.storms}</p>
        <p class="gd-detail">{copy.stormsDetail}</p>
      </section>
      <section class="gd-section">
        <h3>Not in the forecast</h3>
        <div class="gd-list">
          {UNRESOLVED_RISKS.map(risk => (
            <Row key={risk.id} row={risk} compact visual={<span class="gd-glyph-chip" aria-hidden="true"><Glyph id={risk.icon} width={20} height={20} /></span>} />
          ))}
        </div>
      </section>
    </div>
  );
}

function useTouchInput(): boolean {
  const [touch, setTouch] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(TOUCH_MEDIA).matches);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(TOUCH_MEDIA);
    setTouch(mql.matches);
    const onChange = (event: MediaQueryListEvent) => setTouch(event.matches);
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);
  return touch;
}

function ControlsTab({ onHelp }: { readonly onHelp: () => void }) {
  const isTouch = useTouchInput();
  return (
    <div class="gd-stack">
      {CONTROL_SECTIONS.map(section => (
        <section key={section.title} class="gd-section">
          <h3>{section.title}</h3>
          <div class="gd-list">
            {section.rows.map((row, idx) => (
              <div key={idx} class="gd-ctrl-row">
                <span class="gd-ctrl-icon" aria-hidden="true"><Glyph id={row.icon} width={20} height={20} /></span>
                <p class="gd-body-text">{isTouch ? row.touch : row.mouse}</p>
              </div>
            ))}
          </div>
        </section>
      ))}
      <div class="gd-footer-actions">
        <button type="button" class="gd-shortcuts-btn" onClick={onHelp}>
          <Glyph id="info" width={16} height={16} />
          <span>{isTouch ? 'Icons and terms' : 'Shortcuts and terms'}</span>
        </button>
      </div>
    </div>
  );
}

/** Lazy-loaded V1 Guide dialog accessible from Settings or Help, mirroring V2's 6-tab visual guide. */
export function GuideView({ store, onClose, onBack, onHelp, backLabel = 'Settings' }: GuideProps) {
  const [tab, setTab] = useState<GuideTab>('windgram');
  const sheetRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const units = useComputed(() => store.view.intent.value.units).value;
  const wgTheme = useComputed(() => store.view.intent.value.windgramTheme).value;
  const mapTheme = useComputed(() => effectiveMapTheme(store.view.intent.value.theme, store.view.intent.value.satelliteActive)).value;
  const southern = useComputed(() => (store.view.forecast.value.mapCenter?.lat ?? 45) < 0).value;

  useEffect(() => {
    const el = sheetRef.current;
    const opener = document.activeElement as HTMLElement | null;
    if (!el) return;
    el.focus({ preventScroll: true });
    const off = register(el, () => onCloseRef.current(), true);
    const onTabKey = (event: KeyboardEvent) => trapModalFocus(el, event);
    // Block map/route shortcuts even if focus briefly lands on document.body (e.g. clicking Retry), while letting Escape and Tab pass through.
    const onWindowKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Tab') return;
      if (!(event.target instanceof Node && el.contains(event.target))) {
        event.stopPropagation();
      }
    };
    document.addEventListener('keydown', onTabKey);
    window.addEventListener('keydown', onWindowKey, true);
    return () => {
      document.removeEventListener('keydown', onTabKey);
      window.removeEventListener('keydown', onWindowKey, true);
      off();
      const active = document.activeElement;
      if (opener?.isConnected && (!active || active === document.body || el.contains(active))) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [tab]);

  const restorePanelFocus = () => bodyRef.current?.focus({ preventScroll: true });

  const selectTab = (next: GuideTab, button?: HTMLElement | null) => {
    setTab(next);
    button?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  };

  const onTabKeyDown = (event: KeyboardEvent, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const count = GUIDE_TABS.length;
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % count;
    else if (event.key === 'ArrowLeft') next = (index - 1 + count) % count;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    if (next < 0) return;
    event.preventDefault();
    const nextId = GUIDE_TABS[next]![0];
    setTab(nextId);
    const button = tabsRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next];
    button?.focus();
    button?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  };

  return (
    <>
      <div class="gd-scrim" aria-hidden="true" onClick={onClose} />
      <section
        ref={sheetRef}
        id="guide-sheet"
        class="gd-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="gd-title"
        tabIndex={-1}
        onKeyDown={event => {
          if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
        }}
      >
        <header class="gd-head">
          <button type="button" class="gd-icon-btn" aria-label={`Back to ${backLabel}`} title={backLabel} onClick={onBack}>
            <Glyph id="back" width={18} height={18} />
          </button>
          <h2 id="gd-title">Guide</h2>
          <button type="button" class="gd-icon-btn" aria-label="Close" title="Close" onClick={onClose}>
            <Glyph id="close" width={13} height={13} />
          </button>
        </header>
        <div class="gd-tabs-wrap">
          <div ref={tabsRef} class="gd-tabs" role="tablist" aria-label="Guide sections">
            {GUIDE_TABS.map(([id, label], index) => {
              const selected = tab === id;
              return (
                <button
                  key={id}
                  id={`gd-tab-${id}`}
                  type="button"
                  role="tab"
                  class="gd-tab"
                  aria-selected={selected}
                  aria-controls="gd-panel"
                  tabIndex={selected ? 0 : -1}
                  onClick={event => selectTab(id, event.currentTarget)}
                  onKeyDown={event => onTabKeyDown(event, index)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
        <div ref={bodyRef} id="gd-panel" class="gd-body" role="tabpanel" aria-labelledby={`gd-tab-${tab}`} tabIndex={0}>
          {tab === 'windgram' ? <WindgramTab units={units} wgTheme={wgTheme} southern={southern} scrollRootRef={bodyRef} onRestoreFocus={restorePanelFocus} /> : null}
          {tab === 'examples' ? <GuideExamplesTab units={units} theme={wgTheme} southern={southern} onRestoreFocus={restorePanelFocus} /> : null}
          {tab === 'symbols' ? <SymbolsTab units={units} mapTheme={mapTheme} /> : null}
          {tab === 'map' ? <MapTab units={units} mapTheme={mapTheme} /> : null}
          {tab === 'accuracy' ? <AccuracyTab units={units} /> : null}
          {tab === 'controls' ? <ControlsTab onHelp={onHelp} /> : null}
        </div>
      </section>
    </>
  );
}
