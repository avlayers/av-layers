import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { assessHour, type DisplayUnits, type PointCardStars, type PointFrame } from '@av/client';
import { solarPosition } from '@av/solar';
import { RAIN_MIN_MM, HEAVY_MM, SNOW_C, CLEAR_PERCENT, CLOUDY_PERCENT } from '@av/windgram/sky';
import { formatVisibility } from '../../layers/visibility';
import { Glyph } from '../../ui/glyphs';
import { positionTip } from '../../ui/term-tip';
import type { PreviewStore } from '../../stores/app-store';

/** One forecast sample. Nearby storms stay in the hazard row. */
export function pointWeather(frame: PointFrame | undefined, stars: PointCardStars | null) {
  if (!frame) return 'Weather unavailable';
  const hour = stars ?? assessHour(frame, null);
  if (hour.hazards.some(h => h.id === 'storm')) return 'Thunderstorm';
  if (hour.rain.state !== 'value') return 'Weather unavailable';
  const rain = hour.rain.mmPerHour;
  if (rain >= RAIN_MIN_MM) {
    const temp = frame.layers['sfc-temp-c'];
    if (temp?.status === 'valid' && temp.value !== null && temp.value <= SNOW_C) return 'Snow';
    return rain >= HEAVY_MM ? 'Heavy rain' : 'Rain';
  }
  if (hour.stormLevel.kind === 'unknown') return 'Weather unavailable';
  const cover = frame.layers['cloud-cover-total'];
  if (cover?.status !== 'valid' || cover.value === null) return 'Weather unavailable';
  return cover.value >= CLOUDY_PERCENT ? 'Cloudy' : cover.value >= CLEAR_PERCENT ? 'Partly cloudy' : 'Clear sky';
}

export type Weather = ReturnType<typeof pointWeather>;

export function PointSky({ point, size, reading }: {
  point: PreviewStore['view']['point']['value'];
  size: number;
  reading?: { units: DisplayUnits; current: boolean };
}) {
  const { at, validMs, card, series } = point;
  if (!at || validMs == null) return null;
  const frame = series?.frames.find(f => Date.parse(f.validTime) === validMs);
  const weather = pointWeather(frame, card?.stars ?? null);
  const icon = <WeatherIcon weather={weather} night={!solarPosition(at.lat, at.lon, validMs).isDaylight} size={size} />;
  if (!reading) return icon;
  const vis = reading.current ? frame?.layers.visibility : undefined;
  const distance = vis?.status === 'valid' && !vis.interpolated && vis.value !== null && vis.value >= 0 && vis.value <= 60_000
    ? formatVisibility(vis.value, reading.units).text : 'unavailable';
  return <SkyReading selection={`${validMs}/${at.lat}/${at.lon}/${point.seriesBuild?.manifest.buildId}`}
    weather={weather} distance={distance}>{icon}</SkyReading>;
}

function SkyReading({ selection, weather, distance, children }: {
  selection: string; weather: Weather; distance: string; children: ComponentChildren;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const preview = useRef(false);
  // Keep the focused trigger mounted so the dismiss stack receives the close on an hour step.
  useLayoutEffect(() => {
    const el = details.current!;
    const close = () => { el.open = false; preview.current = false; };
    close();
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [selection]);
  const show = (el: HTMLDetailsElement) => {
    if (el.open) return;
    preview.current = true;
    el.open = true;
  };
  const leave = (el: HTMLDetailsElement) => { if (preview.current) el.open = false; };
  const label = `Surface visibility ${distance}`;
  return (
    <details ref={details} class="pop point-visibility"
      onPointerEnter={e => { if (e.pointerType === 'mouse') show(e.currentTarget); }}
      onPointerLeave={e => { if (e.pointerType === 'mouse') leave(e.currentTarget); }}
      onFocusIn={e => { if (e.currentTarget.querySelector(':focus-visible')) show(e.currentTarget); }}
      onFocusOut={e => leave(e.currentTarget)}
      onToggle={e => {
        const el = e.currentTarget;
        if (el.open) positionTip(el.firstElementChild, el.lastElementChild, true);
        else preview.current = false;
      }}>
      <summary class="point-sky" aria-label={`${weather}. ${label}`} onClick={e => {
        // A click pins the preview already opened by hover or keyboard focus.
        if (preview.current && details.current?.open) e.preventDefault();
        preview.current = false;
      }}>
        {children}
        <Glyph id="visibility" width={11} height={11} />
      </summary>
      <div class="pop-body term-tip-body"><span>Surface visibility <strong>{distance}</strong></span></div>
    </details>
  );
}

export function WeatherIcon({ weather, night, size }: { weather: Weather; night: boolean; size: number }) {
  const partly = weather === 'Partly cloudy', storm = weather === 'Thunderstorm', heavy = weather === 'Heavy rain';
  const snow = weather === 'Snow', wet = heavy || storm || snow || weather === 'Rain';
  return (
    <svg width={size} height={size} viewBox="-12 -12 24 24" role="img" aria-label={weather}
      fill="none" stroke="var(--av-text-muted)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      {weather === 'Weather unavailable' ? <path d="M-5 0H5" /> : <>
        {partly || weather === 'Clear sky' ? (
          <g transform={partly ? 'translate(-4 -4) scale(.71)' : undefined}>
            {night ? <path fill="var(--av-surface-track)" d="M2-9a9 9 0 1 0 7 13A9 9 0 0 1 2-9Z" /> : (
              <g fill="var(--av-warn)" stroke="var(--av-text-warn)">
                <circle r="5.3" />
                <path d="M0-8v-2.5M0 8v2.5M8 0h2.5M-8 0h-2.5M6 6l1.6 1.6M-6-6l-1.6-1.6M6-6l1.6-1.6M-6 6l-1.6 1.6" />
              </g>
            )}
          </g>
        ) : null}
        {weather !== 'Clear sky' && <path fill={heavy || storm ? 'var(--av-border)' : 'var(--av-surface-track)'}
          transform={wet ? 'translate(0 -2)' : partly ? 'translate(1 5)' : 'translate(0 3)'} d="M-6.5 4h12a4 4 0 0 0 .4-8 5.5 5.5 0 0 0-10.4-1A4.5 4.5 0 0 0-6.5 4Z" />}
        {storm ? <path fill="var(--av-warn)" stroke="var(--av-text-warn)" stroke-width=".9" d="M0-2h4L1 3h3l-7 8 2-6h-3Z" />
          : snow ? <path stroke="var(--av-link)" d="M-4 7h8M-2 3.5l4 7M-2 10.5l4-7" />
          : wet && <path stroke="var(--av-link)" stroke-width="2.4" d={heavy ? 'M-4 5l-1.5 4M1 5l-1.5 4M6 5l-1.5 4' : 'M-2 5l-1.5 4M4 5l-1.5 4'} />}
      </>}
    </svg>
  );
}
