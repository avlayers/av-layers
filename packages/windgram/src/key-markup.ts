// The chart keys' parts, in the host's key classes (the preview's ui/key.css): titled groups of chips, each chip a
// swatch drawn with the chart's own markup and classes on its plot, in its theme.

import { formatNumber } from '@av/client';
import { WIND_SPEED_KNOT_THRESHOLDS } from '@av/contracts/units';
import { convertQuantity, knotsToMps, unitLabel, type UnitSystem } from './windgram-format.ts';
import { barbShapeMarkup } from './windgram-glyphs.ts';
import { escapeMarkup as escape, SVG_NS } from './windgram-markup.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { windBarbTierClass } from './windgram-wind-tiers.ts';
import { barbGeometry } from './wind-barb.ts';

/** Which chart a swatch copies: its classes and theme decide the swatch's colours, as on the chart. */
export interface KeyChart {
  /** The chart's view class beside `windgram`, e.g. `wg-meteogram`; empty for the Windgram. */
  readonly view: string;
  readonly theme: WindgramTheme;
}

/** One chip: a 22x12 swatch on the chart's plot, then its label; `title` explains it on hover. */
export function keyChip(chart: KeyChart, swatch: string, label: string, title?: string): string {
  return `<span class="mini-chip"${title ? ` title="${escape(title)}"` : ''}>` +
    `<svg xmlns="${SVG_NS}" viewBox="0 0 22 12" width="22" height="12" aria-hidden="true" class="windgram${chart.view ? ` ${chart.view}` : ''}" data-wg-theme="${chart.theme}">` +
    `<rect class="wg-key-plot" width="22" height="12"/>${swatch}</svg>${escape(label)}</span>`;
}

/** A row of chips under its title, as the layer Key groups its overlays; an empty title leaves the row bare. */
export const keyGroup = (title: string, chips: readonly string[]): string =>
  `<div class="mini-scale-block">${title ? `<p class="mini-scale-label">${escape(title)}</p>` : ''}<div class="mini-scale-row">${chips.join('')}</div></div>`;

/** The wind group's title, with the pilot's wind unit. */
export const windTitle = (system: UnitSystem): string => `Wind (${unitLabel('wind', system)})`;

/**
 * Calm, then one barb per chart wind tier, each in its tier's colour and labelled with its range in the pilot's
 * unit. The barbs quantise in knots (WMO); the key never shows knots.
 */
export function windTierChips(chart: KeyChart, system: UnitSystem, southernHemisphere: boolean): string[] {
  const { greenMaxKt, whiteMaxKt, yellowMaxKt, redMaxKt } = WIND_SPEED_KNOT_THRESHOLDS;
  const limit = (kt: number) => formatNumber(convertQuantity(knotsToMps(kt), 'wind', system)!, 0);
  // A barb staff points into the wind: from the west it runs left of the station, feathers up (down in the south).
  const barb = (kt: number) =>
    `<g transform="translate(${kt ? `19 ${southernHemisphere ? 2.5 : 9.5}` : '11 6'})" class="${windBarbTierClass(kt)}">${barbShapeMarkup(barbGeometry(kt, 270, 13, southernHemisphere))}</g>`;
  return [
    keyChip(chart, barb(0), 'Calm'),
    keyChip(chart, barb(10), `< ${limit(greenMaxKt)}`),
    keyChip(chart, barb(15), `${limit(greenMaxKt)}–${limit(whiteMaxKt)}`),
    keyChip(chart, barb(25), `${limit(whiteMaxKt)}–${limit(yellowMaxKt)}`),
    keyChip(chart, barb(35), `${limit(yellowMaxKt)}–${limit(redMaxKt)}`),
    keyChip(chart, barb(50), `${limit(redMaxKt)}+`),
  ];
}
