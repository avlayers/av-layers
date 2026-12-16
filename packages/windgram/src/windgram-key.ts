// Visual chart key: climb bands, wind barb strip, and mark legend.

import { formatNumber } from '@av/client';
import { SINK_RATE_MPS } from '@av/soaring';
import { CLIMB_BANDS, WIND_SPEED_KNOT_THRESHOLDS } from '@av/contracts/units';
import { climbBandRange } from './windgram-climb.ts';
import { CLOUD_SCT_RH_PERCENT } from './windgram-clouds.ts';
import { convertQuantity, formatQuantity, knotsToMps, unitLabel, type UnitSystem } from './windgram-format.ts';
import { barbShapeMarkup, boltPath, CALM_RADIUS, SNOWFLAKE_PATH } from './windgram-glyphs.ts';
import { escapeMarkup as escape, missingDataPattern, SVG_NS } from './windgram-markup.ts';
import { windgramSeriesDefinitions } from './windgram-view.ts';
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

const plot = '<rect x="2" y="2" width="28" height="18" rx="3" fill="var(--wg-plot)"/>';
const icon = (content: string) => `<svg xmlns="${SVG_NS}" viewBox="0 0 32 22" width="32" height="22" aria-hidden="true">${content}</svg>`;
const item = (svg: string, label: string, detail?: string, title?: string) =>
  `<div class="wg-key-item"${title ? ` title="${escape(title)}"` : ''}>${svg}<div><strong>${escape(label)}</strong>${detail ? `<span>${escape(detail)}</span>` : ''}</div></div>`;

/** The More rows: the sky strip, the thin guide lines in their chart colour and dash, the launch wedge and, on DSM builds, the ground over trees and buildings. */
function renderKeyMore(usesDsm: boolean): string {
  // Broken, overcast, and high cloud above the chart: the strip along the plot top, in the theme's sky fills.
  const sky = icon(
    `${plot}<path d="M2 5C2 3.3 3.3 2 5 2H11.3V7H2Z" fill="var(--wg-sky-bkn)"/>` +
    '<rect x="11.3" y="2" width="9.4" height="5" fill="var(--wg-sky-ovc)"/><path d="M11.3 7H20.7" stroke="#475569" stroke-opacity=".75" stroke-width=".9"/>' +
    '<path d="M20.7 2H27C28.7 2 30 3.3 30 5V7H20.7Z" fill="var(--wg-sky-high)"/><path d="M20.7 7H30" stroke="#e2e8f0" stroke-opacity=".62" stroke-width=".85" stroke-dasharray="4 3"/>',
  );
  const series = windgramSeriesDefinitions();
  const guide = (key: string) => {
    const [, label, color, dash] = series.find(([id]) => id === key)!;
    return item(icon(`<path d="M1 11H31" stroke="${color}" stroke-width="1.5"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`), label);
  };
  // The axis wedge at launch height (.wg-launch).
  const launch = icon('<path d="M21 3V19" stroke="#94a3b8" stroke-width="1.2"/><path d="M13 6.5L21 11L13 15.5Z" fill="#2f9e57" stroke="#fff" stroke-linejoin="round"/>');
  // DSM builds: the chart's ground is the surface over trees and buildings.
  const dsmGround = icon(
    `${plot}<path d="M2 20V15H7V12.6A3.4 3.4 0 1 1 9 12.6V15H16V10H22V12.5H26V15H30V20Z" fill="#64748b" stroke="#e2e8f0" stroke-width="1" stroke-linejoin="round"/>`,
  );
  return item(sky, 'Sky cover') + guide('surfaceLclM') + guide('dryLiftTopM') + guide('thermalTopM') + guide('modelTerrainM') + item(launch, 'Launch') +
    (usesDsm ? item(dsmGround, 'Ground', undefined, 'Includes trees and buildings') : '');
}

/** Opens the preview's fixtures page, which draws every sample weather situation in the key's units. */
const examplesLink = (system: UnitSystem) =>
  `<a class="wg-key-examples" href="/windgram-fixtures.html?units=${system}" target="_blank" rel="noopener">Examples</a>`;

export function renderWindgramKey(
  system: UnitSystem,
  usesDsm = false,
  southernHemisphere = false,
  /** The build publishes `storm-level`, so storm hours carry a bolt. */
  storms = false,
): string {
  const freezing = icon(
    `<path d="M1 11H31" stroke="#38bdf8" stroke-width="1.5" stroke-dasharray="5 3"/><path d="${SNOWFLAKE_PATH}" transform="translate(16 11)" fill="none" stroke="#67e8f9"/>`,
  );
  const missing = icon(
    `<defs>${missingDataPattern('wg-key-missing')}</defs><rect x="2" y="2" width="28" height="18" rx="3" fill="url(#wg-key-missing)"/>`,
  );
  const windStrip = renderKeyWindStrip(southernHemisphere);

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

  const lift = icon(
    '<path d="M1 12H31" stroke="#f8fafc" stroke-width="3.6" stroke-linecap="round"/>' +
    '<path d="M1 12H31" stroke="#0f3a6d" stroke-width="1.9" stroke-linecap="round"/>' +
    '<circle cx="9" cy="12" r="3" fill="#0284c7" stroke="#fff" stroke-width="1.3"/>' +
    '<circle cx="23" cy="12" r="3" fill="#0284c7" stroke="#fff" stroke-width="1.3"/>',
  );
  const nativeLift = icon(
    '<path d="M1 12H31" stroke="#7dd3fc" stroke-width="1.8" stroke-dasharray="5 3" stroke-linecap="round"/>' +
    '<circle cx="16" cy="12" r="2.8" fill="#0f172a" stroke="#7dd3fc" stroke-width="1.4"/>',
  );
  const cumulus = icon(
    '<path d="M1 18Q0 12 5 12Q9 3 16 11Q23 10 22 18ZM3 17Q6 11 10 15Q14 9 18 16" fill="#dcebf8" stroke="#486b82"/>' +
    '<path d="M15 18Q11 10 17 10Q19 1 26 5Q32 6 31 18ZM15 16H31" fill="#798fa8" stroke="#293d54"/>',
  );
  const overflow = icon('<path d="M10 11l6-6 6 6m-12 6 6-6 6 6" fill="none" stroke="currentColor" stroke-width="2"/>');
  const cloudDeck = icon(
    plot +
    '<path d="M5 8h22M5 14h22" stroke="currentColor" stroke-linecap="round" stroke-width="1.7" stroke-dasharray=".1 5" opacity=".45"/>',
  );
  // A storm hour: the bolt over the plot's top strip.
  const storm = icon(`${plot}<path d="${boltPath(16, 3, 14)}" fill="#ffd400" stroke="#262034" stroke-width="1.1" stroke-linejoin="round" paint-order="stroke"/>`);
  const ascentIcon = icon(
    plot +
    `<rect x="2" y="12" width="28" height="6" fill="var(--wg-inversion)" fill-opacity=".75"/>` +
    '<ellipse cx="16" cy="6.5" rx="10" ry="3.2" fill="#38bdf8" fill-opacity=".42" stroke="none"/>',
  );
  const subsidenceIcon = icon(
    plot +
    `<rect x="2" y="12" width="28" height="6" fill="var(--wg-inversion)" fill-opacity=".75"/>` +
    '<ellipse cx="16" cy="6.5" rx="10" ry="3.2" fill="var(--wg-subsidence)" fill-opacity=".42" stroke="none"/>',
  );

  return (
    `<div class="windgram-legend">` +
    `<div class="wg-key-head"><strong>Key</strong><span>Net climb ${escape(liftUnit)}, after ${escape(sinkLabel)} sink</span>${examplesLink(system)}</div>` +
    `<div class="wg-key-spectrum">` +
    `<div class="wg-key-bands wg-key-bands-6" role="list" aria-label="Net thermal climb bands">${climbCells}</div>` +
    `<div class="wg-key-backdrops">` +
    `<span class="wg-key-chip"><i class="wg-key-sky-swatch"></i>Neutral sky</span>` +
    `<span class="wg-key-chip"><i class="wg-key-inv-swatch"></i>Inversion</span>` +
    `</div>` +
    `</div>` +
    `<div class="wg-key-wind-box">` +
    `<div class="wg-key-wind-copy"><strong>Wind</strong><span>${windTiers}</span></div>` +
    windStrip +
    `</div>` +
    `<div class="wg-key-grid">` +
    item(lift, 'Top of lift') +
    item(nativeLift, 'Model lift top', 'Beyond map hours') +
    item(cumulus, 'Cu / OD') +
    item(overflow, 'Top above') +
    (storms ? item(storm, 'Storm') : '') +
    item(cloudDeck, 'Moisture', `RH ≥ ${CLOUD_SCT_RH_PERCENT}%`) +
    item(ascentIcon, 'Ascent aloft') +
    item(subsidenceIcon, 'Subsidence') +
    item(freezing, formatQuantity(0, 'temperature', undefined, system)) +
    item(missing, 'No data') +
    `</div>` +
    `<details class="wg-key-more"><summary>More</summary><div class="wg-key-grid">${renderKeyMore(usesDsm)}</div></details>` +
    `</div>`
  );
}
