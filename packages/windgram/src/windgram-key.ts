// Visual chart key: climb bands, wind barb strip, and mark legend.

import { formatNumber } from '@av/client';
import { SINK_RATE_MPS } from '@av/soaring';
import { CLIMB_BANDS, WIND_SPEED_KNOT_THRESHOLDS } from '@av/contracts/units';
import { climbBandRange } from './windgram-climb.ts';
import { CLOUD_SCT_RH_PERCENT } from './windgram-clouds.ts';
import { convertQuantity, formatQuantity, knotsToMps, unitLabel, type UnitSystem } from './windgram-format.ts';
import { barbShapeMarkup, boltPath, CALM_RADIUS, CLOUD_PATH, SNOWFLAKE_PATH } from './windgram-glyphs.ts';
import { isNoGo } from './airspace-limit.ts';
import { cloudDeckPatterns, escapeMarkup as escape, missingDataPattern, SVG_NS, tolPathMarkup } from './windgram-markup.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { windgramSeriesDefinitions, type WindgramView } from './windgram-view.ts';
import { windBarbTierClass } from './windgram-wind-tiers.ts';
import { barbGeometry } from './wind-barb.ts';

function renderKeyWindStrip(southernHemisphere: boolean): string {
  const samples = [[0, 14], [5, 38], [10, 64], [15, 92], [50, 122]] as const;
  const glyphs = samples.map(([kt, x]) =>
    `<g transform="translate(${x} ${kt ? 18 : 18 - CALM_RADIUS})" class="${windBarbTierClass(kt)}" data-key-barb="${kt}">${barbShapeMarkup(barbGeometry(kt, 0, 14, southernHemisphere))}</g>`,
  ).join('');
  const labels = samples.map(([kt, x]) => `<text x="${x}" y="29">${kt}${kt === 50 ? ' kt' : ''}</text>`).join('');
  // Hover-dial sample: face = wind barb colour, ring = gust barb colour, arrow downwind (wind from N points down S)
  const dialSample =
    '<g transform="translate(162 12)" data-key-hover-dial="">' +
    '<circle r="8" fill="#fde047" stroke="#0b1324" stroke-width="0.8"/>' +
    '<circle r="5.8" fill="#78ff78" stroke="#0b1324" stroke-width="0.8"/>' +
    '<path d="M0 -4.1L2.7 3.4L0 1.7L-2.7 3.4Z" transform="rotate(180)" fill="#0b1324"/>' +
    '</g>' +
    '<text x="162" y="29">hover</text>';
  return `<svg xmlns="${SVG_NS}" viewBox="0 0 184 32" width="184" height="32" class="wg-key-wind-svg" aria-hidden="true" text-anchor="middle" fill="#cbd5e1" font-size="8.5" font-family="ui-sans-serif,system-ui,sans-serif"><g class="windgram">${glyphs}</g>${labels}${dialSample}</svg>`;
}

/** Marks a chart only sometimes draws, so the key lists them only then. */
interface WindgramKeyMarks {
  /** The build ships ground over trees and buildings. */
  readonly usesDsm?: boolean;
  readonly southernHemisphere?: boolean;
  /** The build publishes `storm-level`, so storm hours carry a bolt. */
  readonly storms?: boolean;
  /** Airspace over the point: any, and any no-go. */
  readonly airspace?: boolean;
  readonly noGo?: boolean;
  /** Folded nights between day panels. */
  readonly night?: boolean;
}

/** What the chart in `view` draws that the key lists only when present. */
export function windgramKeyMarks(view: Pick<WindgramView, 'airspace' | 'dayPanels'>): Pick<WindgramKeyMarks, 'airspace' | 'noGo' | 'night'> {
  return {
    airspace: !!view.airspace?.some(zone => !isNoGo(zone) || zone.equipment),
    // Equipment zones (TMZ, RMZ) draw without the no-go hue (windgram-airspace.ts).
    noGo: !!view.airspace?.some(zone => isNoGo(zone) && !zone.equipment),
    night: !!view.dayPanels?.some(panel => panel.seamX !== null && panel.seamWidth > 0),
  };
}

/** Opens the preview's fixtures page, which draws every sample weather situation in the key's units. */
const examplesLink = (system: UnitSystem) =>
  `<a class="wg-key-examples" href="/windgram-fixtures.html?units=${system}" target="_blank" rel="noopener">Examples</a>`;

/** The marks as rows like the Meteogram's: each swatch is the chart's own markup and classes on its plot, in its theme. */
function keyRows(system: UnitSystem, theme: WindgramTheme, marks: WindgramKeyMarks): string {
  const row = (swatch: string, label: string, title?: string) =>
    `<li${title ? ` title="${escape(title)}"` : ''}><svg xmlns="${SVG_NS}" viewBox="0 0 22 12" width="22" height="12" aria-hidden="true" class="windgram" data-wg-theme="${theme}">` +
    `<rect class="wg-key-plot" width="22" height="12" rx="2"/>${swatch}</svg>${escape(label)}</li>`;
  const halves = (weak: string, strong: string) => `<rect x="0" width="11" height="12" class="${weak}"/><rect x="11" width="11" height="12" class="${strong}"/>`;
  const line = 'M1 6H21';
  const series = windgramSeriesDefinitions();
  // The chart's height lines (windgram-chart.ts) in their stroke and dash, so theme overrides keyed on the stroke apply; thicker, so a short sample reads.
  const guideLine = (color: string, dash: string | null) =>
    `<path d="${line}" fill="none" stroke="${color}" stroke-width="1.6"${dash ? ` stroke-dasharray="${dash}"` : ''} opacity="0.5"/>`;
  const guide = (key: string, title?: string) => {
    const [, label, color, dash] = series.find(([id]) => id === key)!;
    return row(guideLine(color, dash), label, title);
  };
  // A cloud run as windgram-cloud-svg.ts draws it: body, then the base, which an OD draws heavy with a plot-coloured core.
  const cumulus = (kind: 'cu' | 'od', glaciated = false) => {
    const od = kind === 'od';
    return `<g class="wg-stack${glaciated ? ' wg-cloud-od-glaciated' : ''}" data-cumulus="${kind}"><path d="M2 11Q1 6.5 5 6.5Q8 1 12 5Q17 2.5 19 7.5Q21 8 21 11Z" fill="${od ? '#657d9a' : 'url(#wg-key-cu)'}" stroke-width="1"/>` +
    `<path d="M2 11H21" fill="none" stroke-width="${od ? 2.4 : 1.4}"/>${od ? '<path d="M2 11H21" fill="none" stroke="var(--wg-plot)" stroke-width=".8"/>' : ''}</g>`;
  };
  const deck = (tier: 'sct' | 'bkn') => `<rect y="2" width="22" height="8" class="wg-cloud-deck-${tier}" fill="url(#wg-key-cloud-${tier})"/>`;
  const airspace = (nogo: boolean) =>
    `<g class="wg-as"${nogo ? ' data-nogo=""' : ''}><path d="M0 3H22" class="wg-as-line" data-ceiling=""/><path d="M0 9H22" class="wg-as-line"/></g>`;
  return `<ul class="wg-key-list">${[
    // Lift
    row(`${tolPathMarkup(line, 1.9)}<circle cx="11" cy="6" r="2.2" class="wg-tol-node"/>`, 'Top of lift'),
    row(`<path d="${line}" class="wg-tol-native"/><circle cx="11" cy="6" r="2" class="wg-tol-native-node"/>`, 'Model lift top', 'Beyond map hours'),
    row('<path d="M7 1.5L15 6L7 10.5Z" class="wg-launch"/>', 'Launch'),
    row('<path data-cloud-overflow="" d="M6 5.5l5-4 5 4v2l-5-4-5 4Zm0 4 5-4 5 4v2l-5-4-5 4Z"/>', 'Top above'),
    // Cloud
    row(`<defs><linearGradient id="wg-key-cu" x2="0" y2="1"><stop stop-color="white"/><stop offset="1" stop-color="#8faecb"/></linearGradient></defs>${cumulus('cu')}`, 'Cu'),
    row(cumulus('od'), 'OD'),
    row(cumulus('od', true), 'OD, glaciated top'),
    // A thin or unresolved layer: the compact base marks (cloudGlyph), Cu then OD.
    row((['cu', 'od'] as const).map((kind, i) => `<g class="wg-cloud-symbol" data-cumulus="${kind}" transform="translate(${5.5 + i * 11} 9) scale(.18)"><path d="${CLOUD_PATH}" class="wg-cloud-${kind}"/><path d="M-19 0H21" class="wg-cloud-${kind}-base"/></g>`).join(''), 'Cu / OD base'),
    ...marks.storms ? [row(`<path d="${boltPath(11, 0.5, 11)}" class="wg-storm-bolt"/>`, 'Storm')] : [],
    // One set of fills for the deck and moisture rows.
    row(`<defs>${cloudDeckPatterns('wg-key')}</defs>${deck('sct')}`, 'FEW / SCT'),
    row(deck('bkn'), 'BKN'),
    row('<rect y="2" width="22" height="8" class="wg-cloud-deck-ovc"/>', 'OVC'),
    row(`<rect width="22" height="12" class="wg-cloud-moist" fill="url(#wg-key-moist)"/>`, `Moisture, RH ≥ ${CLOUD_SCT_RH_PERCENT}%`),
    row(
      '<rect width="7.3" height="4" class="wg-sky-bkn"/><rect x="7.3" width="7.4" height="4" class="wg-sky-ovc"/><path d="M7.3 4H14.7" class="wg-sky-ovc-edge"/>' +
      '<rect x="14.7" width="7.3" height="4" class="wg-sky-high"/><path d="M14.7 4H22" class="wg-sky-high-edge"/>',
      'Sky cover', 'Broken, overcast and high cloud above the chart',
    ),
    // Air
    row('', 'Neutral sky'),
    row(halves('wg-inversion-weak', 'wg-inversion-strong'), 'Inversion'),
    row(halves('wg-wave-lift', 'wg-wave-strong'), 'Ascent aloft'),
    row(halves('wg-subsidence-light', 'wg-subsidence-medium'), 'Subsidence'),
    row(`<path d="${line}" class="wg-isotherm-freezing"/><path d="${SNOWFLAKE_PATH}" transform="translate(11 6) scale(.8)" class="wg-freezing-mark"/>`, formatQuantity(0, 'temperature', undefined, system)),
    row(`<path d="${line}" class="wg-isotherm"/>`, 'Isotherm'),
    guide('surfaceLclM'), guide('dryLiftTopM'), guide('thermalTopM'),
    // Ground and limits
    guide('modelTerrainM'),
    ...marks.usesDsm ? [guide('terrainM', 'Includes trees and buildings')] : [],
    ...marks.airspace ? [row(airspace(false), 'Airspace', 'Floor solid, ceiling dashed; TMZ and RMZ both dashed')] : [],
    ...marks.noGo ? [row(airspace(true), 'No-go airspace', 'Floor solid, ceiling dashed')] : [],
    ...marks.night ? [row('<rect x="7" width="8" height="12" class="wg-night-seam-fill"/><path d="M11 0V12" class="wg-night-seam-line"/>', 'Night')] : [],
    row(`<defs>${missingDataPattern('wg-key-missing')}</defs><rect width="22" height="12" fill="url(#wg-key-missing)"/>`, 'No data'),
  ].join('')}</ul>`;
}

export function renderWindgramKey(system: UnitSystem, marks: WindgramKeyMarks = {}, theme: WindgramTheme = 'paper'): string {
  // Barb-tier thresholds in the barb colours: green below, then yellow, red and magenta from.
  const windLimit = (kt: number, digits: number) => formatNumber(convertQuantity(knotsToMps(kt), 'wind', system)!, digits);
  const windTiers =
    `<b class="is-ok">&lt; ${windLimit(WIND_SPEED_KNOT_THRESHOLDS.greenMaxKt, 1)}</b> · ` +
    `<b class="is-caution">${windLimit(WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt, 0)}+</b> · ` +
    `<b class="is-danger">${windLimit(WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt, 0)}+</b> · ` +
    `<b class="is-pennant">${windLimit(WIND_SPEED_KNOT_THRESHOLDS.redMaxKt, 0)}+</b> ${escape(unitLabel('wind', system))}`;
  const liftUnit = unitLabel('lift', system);
  const sinkLabel = formatQuantity(SINK_RATE_MPS, 'lift', system === 'metric' ? 1 : 0, system);
  const climbCells = CLIMB_BANDS.map(({ className, label }, i) => {
    const range = climbBandRange(i, system);
    const shortName = i === 0 ? 'Marginal' : label.split(' ')[0]!;
    return (
      `<div class="wg-key-band" role="listitem" tabindex="0" aria-label="${escape(`${label}: ${range} ${liftUnit}`)}">` +
      `<span class="wg-key-band-lbl">${escape(shortName)}</span>` +
      `<span class="wg-key-seg ${escape(className)}"></span>` +
      `<span class="wg-key-band-rng">${escape(range)}</span>` +
      `</div>`
    );
  }).join('');

  return (
    `<div class="windgram-legend">` +
    `<div class="wg-key-head"><span>Net climb ${escape(liftUnit)}, after ${escape(sinkLabel)} sink</span>${examplesLink(system)}</div>` +
    `<div class="wg-key-spectrum">` +
    `<div class="wg-key-bands wg-key-bands-6" role="list" aria-label="Net thermal climb bands">${climbCells}</div>` +
    `</div>` +
    `<div class="wg-key-wind-box">` +
    `<div class="wg-key-wind-copy"><strong>Wind</strong><span>${windTiers}</span></div>` +
    renderKeyWindStrip(marks.southernHemisphere ?? false) +
    `</div>` +
    keyRows(system, theme, marks) +
    `</div>`
  );
}
