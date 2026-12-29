// The Windgram's key in the layer Key's form: the climb ramp, the wind tiers, then the marks in titled chip groups.

import { baseUnitSystem, formatNumber, resolvedClimbUnit, resolvedWindUnit } from '@av/client';
import { SINK_RATE_MPS } from '@av/soaring';
import { CLIMB_BANDS } from '@av/contracts/units';
import { isCaution, isNoGo } from './airspace-limit.ts';
import { keyChip, keyGroup, windTierChips, windTitle, type KeyChart } from './key-markup.ts';
import { CLOUD_SCT_RH_PERCENT } from './windgram-clouds.ts';
import { convertQuantity, formatQuantity, unitLabel, type DisplayUnits } from './windgram-format.ts';
import { boltPath, CLOUD_PATH, SNOWFLAKE_PATH } from './windgram-glyphs.ts';
import { cloudDeckPatterns, escapeMarkup as escape, missingDataPattern, svgIdentifier, tolPathMarkup } from './windgram-markup.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { windgramSeriesDefinitions, type WindgramView } from './windgram-view.ts';

/** A climb in the pilot's unit, as the key's ramp labels it. */
const climbLimit = (mps: number, system: DisplayUnits): string => {
  const val = convertQuantity(mps, 'lift', system)!;
  return resolvedClimbUnit(system) === 'ft/min' ? String(Math.round(val / 5) * 5) : String(Number(val.toFixed(2)));
};

/** Marks a chart only sometimes draws, so the key lists them only then. */
interface WindgramKeyMarks {
  /** The build ships ground over trees and buildings. */
  readonly usesDsm?: boolean;
  readonly southernHemisphere?: boolean;
  /** The build publishes `storm-level`, so storm hours carry a bolt. */
  readonly storms?: boolean;
  /** Airspace over the point: controlled/radio, caution/conditional, and hard no-go. */
  readonly airspace?: boolean;
  readonly caution?: boolean;
  readonly noGo?: boolean;
  /** Folded nights between day panels. */
  readonly night?: boolean;
  /** Unique prefix for SVG `<defs>` IDs when multiple keys coexist in one document. */
  readonly idPrefix?: string;
  /** Whether to include the `Examples` link in the key header (defaults to true). */
  readonly examples?: boolean;
}

/** What the chart in `view` draws that the key lists only when present. */
export function windgramKeyMarks(view: Pick<WindgramView, 'airspace' | 'dayPanels'>): Pick<WindgramKeyMarks, 'airspace' | 'caution' | 'noGo' | 'night'> {
  const zones = view.airspace ?? [];
  return {
    airspace: zones.some(zone => (!isNoGo(zone) && !isCaution(zone)) || zone.equipment),
    // Equipment zones (TMZ, RMZ) draw without the no-go or caution hue (windgram-airspace.ts).
    caution: zones.some(zone => isCaution(zone) && !zone.equipment),
    noGo: zones.some(zone => isNoGo(zone) && !zone.equipment),
    night: !!view.dayPanels?.some(panel => panel.seamX !== null && panel.seamWidth > 0),
  };
}

/** URL for the preview's fixtures gallery, preserving base system, mixed overrides, and optional chart theme. */
export function fixturesGalleryUrl(system: DisplayUnits, theme?: WindgramTheme): string {
  const base = baseUnitSystem(system), climb = resolvedClimbUnit(system), wind = resolvedWindUnit(system);
  const extra = `${climb !== (base === 'imperial' ? 'ft/min' : 'm/s') ? `&climb=${climb === 'ft/min' ? 'fpm' : 'ms'}` : ''}` +
    `${wind !== (base === 'imperial' ? 'mph' : 'km/h') ? `&wunit=${wind === 'mph' ? 'mph' : 'kmh'}` : ''}` +
    `${theme ? `&theme=${theme}` : ''}`;
  return `/windgram-fixtures.html?units=${base}${extra}`;
}

/** Opens the preview's fixtures page, which draws every sample weather situation in the key's units. */
const examplesLink = (system: DisplayUnits) =>
  `<a class="key-action wg-key-examples" href="${fixturesGalleryUrl(system)}" target="_blank" rel="noopener">Examples</a>`;

/** The marks in titled chip groups: each swatch is the chart's own markup and classes on its plot, in its theme. */
function markGroups(system: DisplayUnits, chart: KeyChart, marks: WindgramKeyMarks): string {
  const idPrefix = svgIdentifier(marks.idPrefix ?? 'wg-key');
  const row = (swatch: string, label: string, title?: string) => keyChip(chart, swatch, label, title);
  const halves = (weak: string, strong: string) => `<rect x="0" width="11" height="12" class="${weak}"/><rect x="11" width="11" height="12" class="${strong}"/>`;
  const line = 'M1 6H21';
  const series = windgramSeriesDefinitions();
  // The chart's height lines (windgram-chart.ts) in their stroke and dash, so theme overrides keyed on the stroke apply; thicker, so a short sample reads.
  const guide = (key: string, title?: string) => {
    const [, label, color, dash] = series.find(([id]) => id === key)!;
    return row(`<path d="${line}" fill="none" stroke="${color}" stroke-width="1.6"${dash ? ` stroke-dasharray="${dash}"` : ''} opacity="0.5"/>`, label, title);
  };
  // A cloud run as windgram-cloud-svg.ts draws it: body, then the base, which an OD draws heavy with a plot-coloured core.
  const cumulus = (kind: 'cu' | 'od', glaciated = false) => {
    const od = kind === 'od';
    return `<g class="wg-stack${glaciated ? ' wg-cloud-od-glaciated' : ''}" data-cumulus="${kind}"><path d="M2 11Q1 6.5 5 6.5Q8 1 12 5Q17 2.5 19 7.5Q21 8 21 11Z" fill="${od ? '#657d9a' : `url(#${idPrefix}-cu)`}" stroke-width="1"/>` +
    `<path d="M2 11H21" fill="none" stroke-width="${od ? 2.4 : 1.4}"/>${od ? '<path d="M2 11H21" fill="none" stroke="var(--wg-plot)" stroke-width=".8"/>' : ''}</g>`;
  };
  const deck = (tier: 'sct' | 'bkn') => `<rect y="2" width="22" height="8" class="wg-cloud-deck-${tier}" fill="url(#${idPrefix}-cloud-${tier})"/>`;
  const airspace = (attr: string, dashFloor = false) =>
    `<g class="wg-as"${attr}><path d="M0 3H22" class="wg-as-line" data-ceiling=""/><path d="M0 9H22" class="wg-as-line"${dashFloor ? ' data-ceiling=""' : ''}/></g>`;
  return [
    keyGroup('Lift', [
      row(`${tolPathMarkup(line, 1.9)}<circle cx="11" cy="6" r="2.2" class="wg-tol-node"/>`, 'Top of lift'),
      row(`<path d="${line}" class="wg-tol-native"/><circle cx="11" cy="6" r="2" class="wg-tol-native-node"/>`, 'Model lift top', 'Beyond map hours'),
      row('<path d="M7 1.5L15 6L7 10.5Z" class="wg-launch"/>', 'Launch'),
      row('<path data-cloud-overflow="" d="M6 5.5l5-4 5 4v2l-5-4-5 4Zm0 4 5-4 5 4v2l-5-4-5 4Z"/>', 'Top above'),
    ]),
    keyGroup('Cloud', [
      row(`<defs><linearGradient id="${idPrefix}-cu" x2="0" y2="1"><stop stop-color="white"/><stop offset="1" stop-color="#8faecb"/></linearGradient></defs>${cumulus('cu')}`, 'Cu'),
      row(cumulus('od'), 'OD'),
      row(cumulus('od', true), 'OD, glaciated top'),
      // A thin or unresolved layer: the compact base marks (cloudGlyph), Cu then OD.
      row((['cu', 'od'] as const).map((kind, i) => `<g class="wg-cloud-symbol" data-cumulus="${kind}" transform="translate(${5.5 + i * 11} 9) scale(.18)"><path d="${CLOUD_PATH}" class="wg-cloud-${kind}"/><path d="M-19 0H21" class="wg-cloud-${kind}-base"/></g>`).join(''), 'Cu / OD base'),
      ...marks.storms ? [row(`<path d="${boltPath(11, 0.5, 11)}" class="wg-storm-bolt"/>`, 'Storm')] : [],
      // One set of fills for the deck and moisture rows.
      row(`<defs>${cloudDeckPatterns(idPrefix)}</defs>${deck('sct')}`, 'FEW / SCT'),
      row(deck('bkn'), 'BKN'),
      row('<rect y="2" width="22" height="8" class="wg-cloud-deck-ovc"/>', 'OVC'),
      row(`<rect width="22" height="12" class="wg-cloud-moist" fill="url(#${idPrefix}-moist)"/>`, `Moisture, RH ≥ ${CLOUD_SCT_RH_PERCENT}%`),
      row(
        '<rect width="7.3" height="4" class="wg-sky-bkn"/><rect x="7.3" width="7.4" height="4" class="wg-sky-ovc"/><path d="M7.3 4H14.7" class="wg-sky-ovc-edge"/>' +
        '<rect x="14.7" width="7.3" height="4" class="wg-sky-high"/><path d="M14.7 4H22" class="wg-sky-high-edge"/>',
        'Sky cover', 'Broken, overcast and high cloud above the chart',
      ),
    ]),
    keyGroup('Air', [
      row('', 'Neutral sky'),
      row(halves('wg-inversion-weak', 'wg-inversion-strong'), 'Inversion'),
      row(halves('wg-wave-lift', 'wg-wave-strong'), 'Ascent aloft'),
      row(halves('wg-subsidence-light', 'wg-subsidence-medium'), 'Subsidence'),
      row(`<path d="${line}" class="wg-isotherm-freezing"/><path d="${SNOWFLAKE_PATH}" transform="translate(11 6) scale(.8)" class="wg-freezing-mark"/>`, formatQuantity(0, 'temperature', undefined, system)),
      row(`<path d="${line}" class="wg-isotherm"/>`, 'Isotherm'),
      guide('surfaceLclM'), guide('dryLiftTopM'), guide('thermalTopM'),
    ]),
    keyGroup('Ground and limits', [
      guide('modelTerrainM'),
      ...marks.usesDsm ? [guide('terrainM', 'Includes trees and buildings')] : [],
      ...marks.airspace ? [row(airspace(''), 'Airspace', 'Floor solid, ceiling dashed; TMZ and RMZ both dashed')] : [],
      ...marks.caution ? [row(airspace(' data-caution=""', true), 'Caution airspace', 'Both dashed · conditional')] : [],
      ...marks.noGo ? [row(airspace(' data-nogo=""'), 'No-go airspace', 'Floor solid, ceiling dashed')] : [],
      ...marks.night ? [row('<rect x="7" width="8" height="12" class="wg-night-seam-fill"/><path d="M11 0V12" class="wg-night-seam-line"/>', 'Night')] : [],
      row(`<defs>${missingDataPattern(`${idPrefix}-missing`)}</defs><rect width="22" height="12" fill="url(#${idPrefix}-missing)"/>`, 'No data'),
    ]),
  ].join('');
}

export function renderWindgramKey(system: DisplayUnits, marks: WindgramKeyMarks = {}, theme: WindgramTheme = 'paper'): string {
  const chart: KeyChart = { view: '', theme };
  const liftUnit = unitLabel('lift', system);
  const sink = formatNumber(convertQuantity(SINK_RATE_MPS, 'lift', system)!, resolvedClimbUnit(system) === 'ft/min' ? 0 : 1);
  // The layer Key's banded ramp: each label names where its band starts; the band's name and range on hover.
  const stops = CLIMB_BANDS.map(({ color, label, minMps, maxMps }, i) => {
    const start = climbLimit(minMps, system), open = maxMps === Infinity;
    const name = `${label}: ${open ? `≥ ${start}` : `${i ? `${start}–` : '< '}${climbLimit(maxMps, system)}`} ${liftUnit}`;
    return `<div class="key-stop" role="listitem" title="${escape(name)}" aria-label="${escape(name)}">` +
      `<span style="--swatch-bg:${color}"></span><span>${start}${open ? '+' : ''}</span></div>`;
  }).join('');
  // Hover-dial sample: face = wind barb colour, ring = gust barb colour, arrow downwind (wind from N points down S).
  const dial = '<g transform="translate(11 6) scale(.62)" data-key-hover-dial="">' +
    '<circle r="8" fill="#fde047" stroke="#0b1324" stroke-width="0.8"/><circle r="5.8" fill="#78ff78" stroke="#0b1324" stroke-width="0.8"/>' +
    '<path d="M0 -4.1L2.7 3.4L0 1.7L-2.7 3.4Z" transform="rotate(180)" fill="#0b1324"/></g>';
  return (
    `<div class="windgram-legend">` +
    `<div class="wg-key-head"><p class="key-title">Net climb (${escape(liftUnit)}) · after ${escape(sink)} sink</p>${marks.examples === false ? '' : examplesLink(system)}</div>` +
    `<div class="key-ramp" data-banded="" role="list" aria-label="Net thermal climb bands">${stops}</div>` +
    keyGroup(windTitle(system), [...windTierChips(chart, system, marks.southernHemisphere ?? false), keyChip(chart, dial, 'Hover')]) +
    markGroups(system, chart, marks) +
    `</div>`
  );
}
