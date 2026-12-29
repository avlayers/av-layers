import type { DisplayUnits } from '@av/client';
import type { WindgramTheme } from '@av/windgram';
import type { Scenario, WindgramMount } from '@av/windgram/guide-examples';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { importWithStyles } from '../../platform/import-with-styles';
import { online } from '../../platform/network';
import { Glyph } from '../../ui/glyphs';
import {
  EXAMPLE_GROUPS,
  FULL_HEIGHT_SCENARIOS,
  GUIDE_COPY
} from './guide-content';

export type GuideExamplesMod = typeof import('@av/windgram/guide-examples');
type ForecastOf = ReturnType<GuideExamplesMod['scenarioForecast']>;

let cachedMod: GuideExamplesMod | null = null;
let inFlightMod: Promise<GuideExamplesMod> | null = null;
const forecastCache = new WeakMap<Scenario, ForecastOf>();

/** Returns the cached `@av/windgram/guide-examples` module once loaded (offline-safe across tabs and re-opens). */
export function peekGuideExamples(): GuideExamplesMod | null {
  return cachedMod;
}

/** Loads `@av/windgram/guide-examples` + `windgram-chart.css` once, deduplicated across Guide's Windgram and Examples tabs. */
export function loadGuideExamples(): Promise<GuideExamplesMod> {
  if (cachedMod) return Promise.resolve(cachedMod);
  inFlightMod ??= importWithStyles(
    () => import('@av/windgram/guide-examples').then(({
      SCENARIOS, scenarioForecast, scenarioNote, buildWindgramView, mountWindgram, fixturesGalleryUrl, mountChartKey
    }) => ({
      SCENARIOS, scenarioForecast, scenarioNote, buildWindgramView, mountWindgram, fixturesGalleryUrl, mountChartKey
    })),
    'guide-examples',
    ['windgram', 'route-section']
  ).then(loaded => {
    cachedMod = loaded;
    return loaded;
  }).finally(() => {
    inFlightMod = null;
  });
  return inFlightMod;
}

function boundedChartHeight(): number {
  const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800;
  return Math.min(390, Math.max(240, Math.round(vh * 0.46)));
}

/** Interactive live Windgram rendered for a single synthetic weather scenario. */
function LiveScenarioChart({ scenario, mod, units, theme, heightRange }: {
  readonly scenario: Scenario;
  readonly mod: GuideExamplesMod;
  readonly units: DisplayUnits;
  readonly theme: WindgramTheme;
  readonly heightRange: 'soaring' | 'full';
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const readoutRef = useRef<HTMLParagraphElement>(null);
  const chartRef = useRef<WindgramMount | null>(null);
  const forecast = useMemo(() => {
    let cached = forecastCache.get(scenario);
    if (!cached) {
      cached = mod.scenarioForecast(scenario);
      forecastCache.set(scenario, cached);
    }
    return cached;
  }, [mod, scenario]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let width = host.clientWidth || 340;
    let raf = 0;
    const draw = () => {
      const view = mod.buildWindgramView(forecast, {
        unitSystem: units,
        timeZone: forecast.site.timeZone,
        widthPx: Math.max(260, width),
        heightPx: boundedChartHeight(),
        heightRange,
        hours: { timeZone: forecast.site.timeZone, dateKey: scenario.date }
      });
      if (!chartRef.current) {
        chartRef.current = mod.mountWindgram(host, {
          view,
          idPrefix: `gd-${scenario.id}`,
          theme,
          readout: readoutRef.current
        });
      } else {
        chartRef.current.update(view, theme);
      }
    };
    draw();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      const next = host.clientWidth;
      if (next > 0 && Math.abs(next - width) > 4) {
        width = next;
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(draw);
      }
    }) : null;
    observer?.observe(host);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      chartRef.current?.dispose();
      chartRef.current = null;
    };
  }, [forecast, heightRange, mod, scenario.date, scenario.id, theme, units]);

  return (
    <>
      <div ref={hostRef} class="gd-example-chart" data-wg-theme={theme} />
      <p ref={readoutRef} id={`gd-ex-readout-${scenario.id}`} class="sr-only" role="status" aria-live="polite" />
    </>
  );
}

/** Examples tab: 20 offline-ready live Windgram scenarios plus an online link to recorded real days. */
export function GuideExamplesTab({ units, theme, southern, onRestoreFocus }: {
  readonly units: DisplayUnits;
  readonly theme: WindgramTheme;
  readonly southern: boolean;
  readonly onRestoreFocus?: () => void;
}) {
  const [mod, setMod] = useState<GuideExamplesMod | null>(() => cachedMod);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>(() => cachedMod ? 'ready' : 'loading');
  const [retryCount, setRetryCount] = useState(0);
  const [openId, setOpenId] = useState<string>('spring-thermic');
  const [heightMode, setHeightMode] = useState<Record<string, 'soaring' | 'full'>>({});
  const isOnline = online.value;

  useEffect(() => {
    if (cachedMod) {
      setMod(cachedMod);
      setStatus('ready');
      return;
    }
    let live = true;
    setStatus('loading');
    void loadGuideExamples()
      .then(loaded => {
        if (live) {
          setMod(loaded);
          setStatus('ready');
        }
      })
      .catch(() => { if (live) setStatus('failed'); });
    return () => { live = false; };
  }, [retryCount]);

  const byId = useMemo(() => new Map((mod?.SCENARIOS ?? []).map(item => [item.id, item])), [mod]);

  if (status === 'failed') {
    return (
      <div class="gd-state" role="status">
        <p>{isOnline ? 'Could not load examples' : 'Examples unavailable offline'}</p>
        <button
          type="button"
          class="gd-retry-btn"
          onClick={() => {
            onRestoreFocus?.();
            setRetryCount(n => n + 1);
          }}
        >
          <Glyph id="retry" width={16} height={16} />Retry
        </button>
      </div>
    );
  }

  if (status !== 'ready' || !mod) {
    return <p class="gd-state" role="status">Loading example charts…</p>;
  }

  const href = mod.fixturesGalleryUrl(units, theme);

  return (
    <div class="gd-examples">
      {southern ? <p class="gd-note">{GUIDE_COPY.southernExampleNote}</p> : null}
      {EXAMPLE_GROUPS.map(([groupTitle, ids]) => {
        const items = ids.map(id => byId.get(id)).filter((s): s is Scenario => Boolean(s));
        if (!items.length) return null;
        return (
          <section key={groupTitle} class="gd-section">
            <h3>{groupTitle}</h3>
            <div class="gd-example-list">
              {items.map(scenario => {
                const isOpen = openId === scenario.id;
                const defaultRange = FULL_HEIGHT_SCENARIOS.has(scenario.id) ? 'full' : 'soaring';
                const heightRange = heightMode[scenario.id] ?? defaultRange;
                return (
                  <article key={scenario.id} class="gd-example-card">
                    <h4 class="gd-example-heading">
                      <button
                        type="button"
                        class="gd-example-toggle"
                        aria-expanded={isOpen}
                        aria-controls={isOpen ? `gd-ex-${scenario.id}` : undefined}
                        onClick={event => {
                          const button = event.currentTarget;
                          const opening = openId !== scenario.id;
                          setOpenId(opening ? scenario.id : '');
                          if (opening) {
                            requestAnimationFrame(() => button.scrollIntoView({ block: 'nearest' }));
                          }
                        }}
                      >
                        <span>{scenario.title}</span>
                        <span class="gd-example-chevron" aria-hidden="true">{isOpen ? '−' : '+'}</span>
                      </button>
                    </h4>
                    {isOpen ? (
                      <div id={`gd-ex-${scenario.id}`} class="gd-example-body">
                        <div class="gd-example-meta">
                          <p class="gd-note">{mod.scenarioNote(scenario, units)}</p>
                          <div class="gd-height-switch" role="group" aria-label="Chart height range">
                            <button
                              type="button"
                              aria-pressed={heightRange === 'soaring'}
                              onClick={() => setHeightMode(cur => ({ ...cur, [scenario.id]: 'soaring' }))}
                            >
                              Soaring
                            </button>
                            <button
                              type="button"
                              aria-pressed={heightRange === 'full'}
                              onClick={() => setHeightMode(cur => ({ ...cur, [scenario.id]: 'full' }))}
                            >
                              Full
                            </button>
                          </div>
                        </div>
                        <LiveScenarioChart scenario={scenario} mod={mod} units={units} theme={theme} heightRange={heightRange} />
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}
      <section class="gd-section">
        <h3>Recorded forecasts</h3>
        <p class="gd-note">{isOnline ? GUIDE_COPY.recordedNote : GUIDE_COPY.recordedOffline}</p>
        {isOnline ? (
          <a class="gd-gallery-link" href={href} target="_blank" rel="noopener">
            <span>Recorded days</span>
            <span class="sr-only"> (opens in new tab)</span>
            <Glyph id="external" width={14} height={14} />
          </a>
        ) : (
          <p class="gd-offline-note" role="status">
            <Glyph id="no-signal" width={16} height={16} />
            <span>Offline</span>
          </p>
        )}
      </section>
    </div>
  );
}
