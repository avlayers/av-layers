import { useComputed } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { compassPoint, windSpeedUnitLabel } from '@av/contracts/units';
import { cautionItems, hazardItems } from '../features/point/hazard-items';
import { pointHourFrame, PointSky } from '../features/point/point-weather';
import { surfaceReadout } from '../features/point/point-wind-model';
import { cardWeekday, cardHour } from '../features/point/point-widgets';
import { starFigure } from '../layers/bands';
import type { PreviewView } from '../stores/app-store';
import { STRIP_LINGER_MS } from './gesture-tokens';
import './hour-loupe.css';

type LoupeView = Pick<PreviewView, 'point' | 'intent' | 'forecast'>;

/** Surface conditions while scrubbing the clock or hourly wind strip. */
export function HourLoupe({ view }: { readonly view: LoupeView }) {
  const [source, setSource] = useState<'clock' | 'ribbon' | null>(null);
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
        : target?.closest('.pw-track') ? 'ribbon' : null;
      clearLinger();
      activePointer.current = next ? event.pointerId : null;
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

  if (!source) return null;
  return <HourLoupeBody view={view} source={source} closing={closing} />;
}

function HourLoupeBody({ view, source, closing }: { readonly view: LoupeView; readonly source: 'clock' | 'ribbon'; readonly closing: boolean }) {
  const point = view.point.value;
  const forecast = view.forecast.value;
  const timeZone = forecast.timeZone;
  const units = useComputed(() => view.intent.value.units).value;
  const sameSeries = !forecast.expired && forecast.pendingModel == null &&
    (!forecast.build || !point.seriesBuild || point.seriesBuild.manifest.buildId === forecast.build.manifest.buildId);

  if (!point.open || point.failed || point.outside || !point.card || point.validMs == null) return null;
  const cell = surfaceReadout(point.card, point.site ?? {}, units);
  const unit = windSpeedUnitLabel(units);
  const compass = cell.sfcFromDeg !== null ? compassPoint(cell.sfcFromDeg) : '';
  const validWind = cell.sfcStatus === 'valid';
  const validGust = cell.gustStatus === 'valid';
  const stars = validWind ? point.card?.stars : null;
  const hasHazard = Boolean(stars && (stars.status === 'hazard' || stars.hazards.length > 0));
  const caution = stars ? cautionItems(stars)[0] : undefined;
  const subHazard = validWind && (cell.sfcHazard || hasHazard);
  const subCaution = validWind && !subHazard && Boolean(caution);
  const subLabel = !validWind ? '—'
    : cell.sfcHazard ? '⚠ Wind'
    : hasHazard && stars ? `⚠ ${hazardItems(stars)[0]?.word ?? 'Hazard'}`
    : stars?.stars != null && stars.stars >= 0.5 ? `${starFigure(stars.stars)}★${caution ? ` · ${caution.word}` : ''}`
    : caution ? caution.word
    : stars?.factor === 'night' ? 'Night'
    : stars?.stars === 0 ? 'No lift'
    : cardWeekday(point.validMs, timeZone);

  return (
    <output class="hour-loupe" data-at={source} data-closing={closing ? '' : undefined} aria-live="off">
      <span class="hour-loupe-sky"><PointSky point={point} frame={sameSeries ? pointHourFrame(point) : undefined} build={point.seriesBuild ?? forecast.build} size={26} /></span>
      <span class="hour-loupe-meta">
        <span class="hour-loupe-time">{`${cardWeekday(point.validMs, timeZone)} ${cardHour(point.validMs, timeZone)}`}</span>
        <span class="hour-loupe-sub" data-hazard={subHazard ? '' : undefined} data-caution={subCaution ? '' : undefined}>{subLabel}</span>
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
