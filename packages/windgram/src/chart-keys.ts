// Single-owner chart key and wind-barb scale mount entry for the V1 Guide: avoids loading point-windgram/windgram-panel while keeping Windgram chunks unfractured.

import './styles/windgram-chart.css';
import { displayedWindSpeed, KNOTS_PER_MPS, WIND_SPEED_KNOT_THRESHOLDS, windSpeedUnitLabel } from '@av/contracts/units';
import type { SiteForecast } from './internal-meteo.ts';
import { barbGeometry } from './wind-barb.ts';
import { barbShapeMarkup } from './windgram-glyphs.ts';
import type { DisplayUnits } from './windgram-format.ts';
import { renderWindgramKey } from './windgram-key.ts';
import { escapeMarkup as escape, SVG_NS } from './windgram-markup.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { windBarbTierClass } from './windgram-wind-tiers.ts';

export type ChartKeyKind = 'windgram' | 'barbs' | 'sounding' | 'meteogram';

const BARB_SAMPLES_KT = [0, 5, 10, 15, 25, 35, 50] as const;

function barbSampleLabel(kt: number, units: DisplayUnits): string {
  const unit = windSpeedUnitLabel(units);
  if (kt === 0) return `<${displayedWindSpeed(WIND_SPEED_KNOT_THRESHOLDS.calmKt / KNOTS_PER_MPS, units)} ${unit}`;
  return `${displayedWindSpeed(kt / KNOTS_PER_MPS, units)} ${unit}`;
}

/** WMO wind-barb scale rendered with single-owner `barbGeometry`, `windBarbTierClass`, and active chart theme CSS. */
function barbsKeyMarkup(units: DisplayUnits, theme: WindgramTheme, southern: boolean): string {
  const y = southern ? 8 : 20;
  const items = BARB_SAMPLES_KT.map(kt => {
    const label = barbSampleLabel(kt, units);
    const geom = barbGeometry(kt, 270, 22, southern);
    const cls = windBarbTierClass(kt);
    const shapes = `<g transform="translate(${geom.calm ? '18 14' : `30 ${y}`})" class="${cls}">${barbShapeMarkup(geom)}</g>`;
    return (
      `<div class="wg-barb-item" role="listitem">` +
      `<svg xmlns="${SVG_NS}" class="windgram wg-barb-svg" data-wg-theme="${theme}" width="44" height="34" viewBox="0 0 36 28" aria-hidden="true">${shapes}</svg>` +
      `<span class="wg-barb-label">${escape(label)}</span>` +
      `</div>`
    );
  }).join('');
  return `<div class="wg-barb-scale" role="list" aria-label="Wind barb feather scale">${items}</div>`;
}

interface MountChartKeyOptions {
  readonly idPrefix?: string;
  readonly semantics?: SiteForecast['semantics'];
  readonly signal?: AbortSignal;
}

/** Renders a chart's single-owner legend or barb scale into `host`, lazy-loading Sounding and Meteogram keys on demand. */
export async function mountChartKey(
  host: HTMLElement,
  kind: ChartKeyKind,
  units: DisplayUnits,
  theme: WindgramTheme,
  southern: boolean,
  options: MountChartKeyOptions = {}
): Promise<void> {
  if (options.signal?.aborted) return;
  let html: string;
  if (kind === 'windgram') {
    html = renderWindgramKey(units, {
      idPrefix: options.idPrefix ?? 'gd-wg-key',
      examples: false,
      storms: true,
      airspace: true,
      caution: true,
      noGo: true,
      night: true,
      southernHemisphere: southern
    }, theme);
  } else if (kind === 'barbs') {
    html = barbsKeyMarkup(units, theme, southern);
  } else if (kind === 'sounding') {
    const { soundingKeyMarkup } = await import('./sounding.ts');
    if (options.signal?.aborted) return;
    html = soundingKeyMarkup(theme, units, southern, true);
  } else {
    const { meteogramKeyMarkup } = await import('./meteogram.ts');
    if (options.signal?.aborted) return;
    html = meteogramKeyMarkup(options.semantics ?? { precipitation: null, gust: null }, units, southern, theme);
  }
  if (!options.signal?.aborted) host.innerHTML = html;
}
