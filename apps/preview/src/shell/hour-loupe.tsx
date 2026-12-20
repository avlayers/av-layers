import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { zoneDateKey, type PointFrame } from '@av/client';
import { compassPoint, windSpeedUnitLabel } from '@av/contracts/units';
import { buildPointWindRibbonSeries, resolvePointWindRibbonView } from '../features/point/point-wind-model';
import { cardWeekday, cardHour } from '../features/point/point-widgets';
import type { PreviewStore } from '../stores/app-store';
import { STRIP_LINGER_MS } from './gesture-tokens';
import './hour-loupe.css';

export type SkyKind = 'clear' | 'partly' | 'cloudy' | 'rain' | 'heavy' | 'storm' | 'unknown';

/** Reads sky/precip icon state from a PointFrame, returning `'unknown'` whenever required inputs are missing. */
export function skyKindOf(frame: PointFrame | null): SkyKind {
  if (!frame) return 'unknown';
  const read = (id: string): number | null => {
    const raw = (frame.layers as Readonly<Record<string, { value?: number | null } | number | null | undefined>> | undefined)?.[id];
    const n = typeof raw === 'number' ? raw : raw?.value;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  };
  const precip = read('precip-rate');
  const cape = read('cape-jkg');
  const total = read('cloud-cover-total');
  const low = read('cloud-cover-low'), mid = read('cloud-cover-mid'), high = read('cloud-cover-high');
  if (precip !== null && cape !== null && cape >= 600 && precip >= 1) return 'storm';
  if (precip !== null && precip >= 2.5) return 'heavy';
  if (precip !== null && precip >= 0.2) return 'rain';
  // Never guess clear sky when precip or cloud cover is missing.
  if (precip === null || (total === null && low === null && mid === null && high === null)) return 'unknown';
  const cover = total ?? Math.max(low ?? 0, mid ?? 0, high ?? 0);
  if (cover >= 70) return 'cloudy';
  if (cover >= 25) return 'partly';
  return 'clear';
}

function SkyIcon({ kind }: { readonly kind: SkyKind }) {
  if (kind === 'unknown') return <span class="hour-loupe-unknown" aria-hidden="true">—</span>;
  const sun = kind === 'clear' || kind === 'partly' ? (
    <g class="hour-loupe-sun" transform={kind === 'partly' ? 'translate(-3.2 -3)' : 'translate(0 0)'}>
      <circle r={kind === 'partly' ? 3.5 : 4.4} />
      <path d="M0 -5.2V-7M3.6 -3.6L5 -5M5.2 0H7M3.6 3.6L5 5M0 5.2V7M-3.6 3.6L-5 5M-5.2 0H-7M-3.6 -3.6L-5 -5" />
    </g>
  ) : null;
  const cloud = kind !== 'clear' ? (
    <path class={kind === 'heavy' || kind === 'storm' ? 'hour-loupe-cloud-dark' : 'hour-loupe-cloud'}
      transform={kind === 'partly' ? 'translate(0.6 1.8)' : kind === 'cloudy' ? 'translate(0 0)' : 'translate(0 -2)'}
      d="M-6.5 4h12a4 4 0 0 0 .4-8 5.5 5.5 0 0 0-10.4-1A4.5 4.5 0 0 0-6.5 4z" />
  ) : null;
  const drops = kind === 'rain' ? (
    <path class="hour-loupe-drop" d="M-2.5 4.8l-1.2 3.5M1.6 4.8l-1.2 3.5" />
  ) : kind === 'heavy' ? (
    <path class="hour-loupe-drop" d="M-4 4.8l-1.2 3.5M0 4.8l-1.2 3.5M4 4.8l-1.2 3.5" />
  ) : kind === 'storm' ? (
    <path class="hour-loupe-bolt" d="M0.6 3.2l-2.6 4.2h2.6l-1.4 3.6 3.8-4.8h-2.5z" />
  ) : null;
  return (
    <svg width="26" height="26" viewBox="-12 -12 24 24" aria-hidden="true">
      {sun}{cloud}{drops}
    </svg>
  );
}

/**
 * Big Hour Glance Loupe (#1021): appears above the thumb during Clock / Ribbon / Windgram scrubbing
 * with launch wind, gust, direction arrow, and sky/precip icon, then lingers 450 ms on lift.
 */
export function HourLoupe({ store }: { readonly store: PreviewStore }) {
  const point = store.view.point.value, forecast = store.view.forecast.value, intent = store.view.intent.value;
  const [source, setSource] = useState<'clock' | 'ribbon' | 'chart' | null>(null);
  const [closing, setClosing] = useState(false);
  const activePointer = useRef<number | null>(null);
  const lingerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const clearLinger = () => {
      clearTimeout(lingerRef.current);
      lingerRef.current = undefined;
    };
    const onDown = (event: PointerEvent) => {
      if (!event.isPrimary) return;
      const target = event.target instanceof Element ? event.target : null;
      const next = target?.closest('#clock .ck-tape, #clock .ck-week') ? 'clock'
        : target?.closest('.pw-track') ? 'ribbon'
        : target?.closest('.av-windgram-host, .av-windgram-meteogram') ? 'chart'
        : null;
      if (!next) return;
      clearLinger();
      activePointer.current = event.pointerId;
      setClosing(false);
      setSource(next);
    };
    const onUp = (event: PointerEvent) => {
      if (activePointer.current === null || event.pointerId !== activePointer.current) return;
      activePointer.current = null;
      clearLinger();
      setClosing(true);
      lingerRef.current = setTimeout(() => { setSource(null); setClosing(false); }, STRIP_LINGER_MS);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    return () => {
      clearLinger();
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
    };
  }, []);

  const build = point.seriesBuild ?? forecast.build;
  const selectedMs = point.validMs ?? (forecast.selectedFrame && build
    ? Date.parse(build.manifest.frames.find(f => f.id === forecast.selectedFrame)?.validTime ?? '')
    : null);
  const dayKey = selectedMs !== null && Number.isFinite(selectedMs) ? zoneDateKey(selectedMs, forecast.timeZone) : '';

  const model = useMemo(() => {
    if (!point.open || !source || !build || !dayKey) return null;
    const series = buildPointWindRibbonSeries({
      series: point.series, build, dayKey, timeZone: forecast.timeZone, point: point.at,
      windHeight: intent.windHeight, reference: intent.reference, units: intent.units,
      loading: point.busy, elevationM: point.elevationM, site: point.site
    });
    return resolvePointWindRibbonView(series, {
      selectedFrameId: forecast.selectedFrame, selectedMs, activeCard: point.card,
      site: point.site, units: intent.units, windHeight: intent.windHeight, reference: intent.reference
    });
  }, [point.open, source, build, dayKey, point.series, forecast.timeZone, point.at, intent.windHeight, intent.reference, intent.units, point.busy, point.elevationM, point.site, forecast.selectedFrame, selectedMs, point.card]);

  if (!source || !point.open || point.failed || point.outside || !model || !model.cells.length) return null;
  const cell = model.cells[Math.max(0, model.selectedIndex)] ?? model.cells[0]!;
  const frame = point.series?.frames.find(f => f.id === cell.id) ?? null;
  const sky = skyKindOf(frame);
  const unit = windSpeedUnitLabel(intent.units);
  const compass = cell.sfcFromDeg !== null ? compassPoint(cell.sfcFromDeg) : '';
  const validWind = cell.sfcStatus === 'valid';
  const validGust = cell.gustStatus === 'valid';
  const stars = validWind ? point.card?.stars : null;
  const subLabel = !validWind ? '—'
    : cell.sfcHazard ? '⚠ Wind'
    : stars?.status === 'hazard' ? '⚠ Hazard'
    : stars?.stars != null ? `${stars.stars} ★`
    : cardWeekday(cell.validMs, forecast.timeZone);
  const at = source === 'chart' ? 'chart' : source === 'ribbon' ? 'ribbon' : 'clock';

  return (
    <output class="hour-loupe" data-at={at} data-closing={closing ? '' : undefined} aria-live="off">
      <span class="hour-loupe-sky"><SkyIcon kind={sky} /></span>
      <span class="hour-loupe-meta">
        <span class="hour-loupe-time">{`${cardWeekday(cell.validMs, forecast.timeZone)} ${cardHour(cell.validMs, forecast.timeZone)}`}</span>
        <span class="hour-loupe-sub" data-hazard={validWind && cell.sfcHazard ? '' : undefined}>{subLabel}</span>
      </span>
      <span class="hour-loupe-wind">
        {validWind && cell.sfcFlowDeg !== null ? (
          <span class="hour-loupe-dir">
            <svg class="hour-loupe-arrow" width="15" height="15" viewBox="0 0 16 16" style={{ '--r': `${cell.sfcFlowDeg.toFixed(1)}deg` }} aria-hidden="true">
              <path d="M8 13.8V3.6M8 3.2l-3.2 3.3M8 3.2l3.2 3.3" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>{compass}</span>
          </span>
        ) : null}
        <span class="hour-loupe-pill" data-hatched={!validWind ? '' : undefined} data-hazard={validWind && cell.sfcHazard ? '' : undefined}
          style={validWind && cell.sfcSwatch ? { '--swatch-bg': cell.sfcSwatch.bg, '--swatch-ink': cell.sfcSwatch.ink } : undefined}>
          {cell.sfcText}
        </span>
        {cell.gustText && cell.gustText !== '–' ? (
          <span class="hour-loupe-pill" data-gust="" data-hatched={!validGust ? '' : undefined} data-hazard={validGust && cell.gustHazard ? '' : undefined}
            style={validGust && cell.gustSwatch ? { '--swatch-bg': cell.gustSwatch.bg, '--swatch-ink': cell.gustSwatch.ink } : undefined}>
            {`G${cell.gustText}`}
          </span>
        ) : null}
        <span class="hour-loupe-unit">{unit}</span>
      </span>
    </output>
  );
}
