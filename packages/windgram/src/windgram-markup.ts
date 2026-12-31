// SVG/HTML string helpers shared by the chart and its key.

import type { climbBandForNet } from '@av/contracts/units';
import { svgNumber as fmt, unitLabel, type DisplayUnits } from './windgram-format.ts';

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const escapeMarkup = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
export const svgText = (x: number, y: number, value: string, attrs = '') =>
  `<text x="${fmt(x)}" y="${fmt(y)}" ${attrs}>${escapeMarkup(value)}</text>`;
/** The grey hatch the charts draw where the model has no data. */
export const missingDataPattern = (id: string) =>
  `<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#a7a4c0"/><path d="M0 0L8 8M-2 6L2 10M6-2L10 2" stroke="#77758f" stroke-width="1"/></pattern>`;
/** The height axis's header at right-aligned `x`: heights in MSL, then the Lift w* row's name and unit. */
export const heightAxisHeader = (x: number, system: DisplayUnits, peakNet = false) =>
  svgText(x, 15, `${unitLabel('elevation', system)} MSL`, 'text-anchor="end" class="wg-axis-unit"') +
  `<text x="${fmt(x)}" y="29.5" text-anchor="end" class="wg-lift"${peakNet ? ' textLength="38" lengthAdjust="spacingAndGlyphs"' : ''}>${peakNet ? 'Peak net' : 'Lift w*'}<title>${peakNet ? 'Peak net climb' : 'Thermal strength before glider sink'}</title></text>` +
  svgText(x, 41.5, unitLabel('lift', system), 'text-anchor="end" class="wg-axis-unit"');
const CHIP_DARK = new Set(['wg-climb-light', 'wg-climb-moderate', 'wg-climb-good']);

/** A climb-band chip behind a lift label, or null without a band. */
export function liftChipMarkup(x: number, baseline: number, band: ReturnType<typeof climbBandForNet>, label: string): { markup: string; ink: 'dark' | 'light' } | null {
  if (!band || label === '—' || label === '…') return null;
  const width = Math.max(26, label.length * 7 + 10);
  return {
    ink: CHIP_DARK.has(band.className) ? 'dark' : 'light',
    markup: `<rect class="wg-lift-chip ${band.className}" x="${fmt(x - width / 2)}" y="${fmt(baseline - 12.5)}" width="${fmt(width)}" height="17" rx="4"/>`,
  };
}

/** The top-of-lift line `d`: a light halo under a `coreW` core, with an optional `title`. */
export const tolPathMarkup = (d: string, coreW: number, title = '') =>
  `<path d="${escapeMarkup(d)}" class="wg-tol-halo" stroke-width="${fmt(coreW + 1.9)}" aria-hidden="true"/>` +
  `<path d="${escapeMarkup(d)}" class="wg-tol-core" stroke-width="${coreW}" data-height-series="usableLiftTopM">${title && `<title>${escapeMarkup(title)}</title>`}</path>`;
