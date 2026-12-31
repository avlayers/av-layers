import type { DisplayUnits } from '@av/client';
import skiesUrl from '@av/charts/skies.json?url';
import type { WindgramTheme } from '@av/windgram';
import type { MountedSky, Sky } from '@av/windgram/guide';
import { useEffect, useRef, useState } from 'preact/hooks';
import { importWithStyles } from '../../platform/import-with-styles';
import { online } from '../../platform/network';
import { Glyph } from '../../ui/glyphs';
import { EXAMPLE_GROUPS } from './guide-content';

export type GuideCharts = typeof import('@av/windgram/guide');

/** Loads once and again after a failure; `peek` returns what has loaded, so another tab shows it at once. */
function once<T>(load: () => Promise<T>) {
  let loaded: T | null = null, loading: Promise<T> | null = null;
  return {
    peek: () => loaded,
    load: () => loading ??= load().then(value => loaded = value, error => { loading = null; throw error; }),
  };
}
export const guideCharts = once<GuideCharts>(() => importWithStyles(() => import('@av/windgram/guide'), 'guide', ['windgram', 'route-section']));
const guideSkies = once(async () => {
  const response = await fetch(skiesUrl);
  if (!response.ok) throw new Error(`Skies ${response.status}`);
  return await response.json() as readonly Sky[];
});

function chartCap(): number {
  const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800;
  return Math.min(420, Math.max(260, Math.round(vh * 0.5)));
}

/** A live Windgram of an example. */
function SkyChart({ sky, charts, units, theme }: {
  readonly sky: Sky;
  readonly charts: GuideCharts;
  readonly units: DisplayUnits;
  readonly theme: WindgramTheme;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const readoutRef = useRef<HTMLParagraphElement>(null);
  const chartRef = useRef<MountedSky | null>(null);
  const drawRef = useRef(() => {});
  drawRef.current = () => chartRef.current?.draw(Math.max(260, hostRef.current?.clientWidth || 340), chartCap(), units, theme);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    chartRef.current = charts.mountSky(host, readoutRef.current, sky);
    let width = host.clientWidth, raf = 0;
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      if (host.clientWidth === width) return;
      width = host.clientWidth;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => drawRef.current());
    }) : null;
    observer?.observe(host);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      chartRef.current?.dispose();
      chartRef.current = null;
    };
  }, [charts, sky]);
  useEffect(() => drawRef.current(), [charts, sky, theme, units]);

  return (
    <>
      <div ref={hostRef} class="gd-example-chart av-chart" />
      <p ref={readoutRef} class="sr-only" role="status" />
    </>
  );
}

/** Examples tab: typical and recorded days, each a live Windgram. */
export function GuideExamplesTab({ units, theme, onRestoreFocus }: {
  readonly units: DisplayUnits;
  readonly theme: WindgramTheme;
  readonly onRestoreFocus?: () => void;
}) {
  const [loaded, setLoaded] = useState<{ readonly charts: GuideCharts; readonly skies: readonly Sky[] } | null>(() => {
    const charts = guideCharts.peek(), skies = guideSkies.peek();
    return charts && skies && { charts, skies };
  });
  const [failed, setFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [openId, setOpenId] = useState<string>('spring-thermic');
  const isOnline = online.value;

  useEffect(() => {
    if (loaded) return;
    let live = true;
    setFailed(false);
    Promise.all([guideCharts.load(), guideSkies.load()]).then(
      ([charts, skies]) => { if (live) setLoaded({ charts, skies }); },
      () => { if (live) setFailed(true); }
    );
    return () => { live = false; };
  }, [loaded, retryCount]);

  if (failed) {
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
  if (!loaded) return <p class="gd-state" role="status">Loading example charts…</p>;

  return (
    <div class="gd-examples">
      {EXAMPLE_GROUPS.map(([groupTitle, isIn]) => (
        <section key={groupTitle} class="gd-section">
          <h3>{groupTitle}</h3>
          <div class="gd-example-list">
            {loaded.skies.filter(isIn).map(sky => {
              const isOpen = openId === sky.id;
              return (
                <article key={sky.id} class="gd-example-card">
                  <h4 class="gd-example-heading">
                    <button
                      type="button"
                      class="gd-example-toggle"
                      aria-expanded={isOpen}
                      aria-controls={isOpen ? `gd-ex-${sky.id}` : undefined}
                      onClick={event => {
                        const button = event.currentTarget;
                        setOpenId(isOpen ? '' : sky.id);
                        if (!isOpen) requestAnimationFrame(() => button.scrollIntoView({ block: 'nearest' }));
                      }}
                    >
                      <span>{sky.name}</span>
                      <span class="gd-example-chevron" aria-hidden="true">{isOpen ? '−' : '+'}</span>
                    </button>
                  </h4>
                  {isOpen ? (
                    <div id={`gd-ex-${sky.id}`} class="gd-example-body">
                      <SkyChart key={sky.id} sky={sky} charts={loaded.charts} units={units} theme={theme} />
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
