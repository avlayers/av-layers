// Visual chart key: climb bands, wind barb strip, and mark legend.

import { formatNumber } from '@av/client';
import { SINK_RATE_MPS } from '@av/soaring';
import { CLIMB_BANDS, WIND_SPEED_KNOT_THRESHOLDS, windBarbSpeedColor } from '@av/contracts/units';
import { climbBandRange } from './windgram-climb.ts';
import { CLOUD_BKN_RH_PERCENT, CLOUD_SCT_RH_PERCENT } from './windgram-clouds.ts';
import { convertQuantity, formatQuantity, knotsToMps, unitLabel, type UnitSystem } from './windgram-format.ts';
import { boltPath, CALM_RADIUS, CLOUD_PATH, SNOWFLAKE_PATH } from './windgram-glyphs.ts';
import { escapeMarkup as escape, missingDataPattern, SVG_NS } from './windgram-markup.ts';
import { CLOUD_RH_THRESHOLD_PERCENT } from './windgram-sampling.ts';
import { windgramSeriesDefinitions } from './windgram-view.ts';
import { barbGeometry } from './wind-barb.ts';

function renderKeyWindStrip(southernHemisphere: boolean): string {
  const samples = [
    { kt: 0, x: 14, label: '0' },
    { kt: 5, x: 38, label: '5' },
    { kt: 10, x: 64, label: '10' },
    { kt: 15, x: 92, label: '15' },
    { kt: 50, x: 122, label: '50 kt' },
  ] as const;
  const glyphs = samples
    .map(({ kt, x, label }) => {
      const geo = barbGeometry(kt, 0, 14, southernHemisphere);
      const color = windBarbSpeedColor(kt);
      const body = geo.calm
        ? `<circle r="${CALM_RADIUS}" fill="none" stroke="${color}" stroke-width="1.35"/>`
        : `<path d="${geo.staff}" fill="none" stroke="${color}" stroke-width="1.35" stroke-linecap="round"/>` +
          geo.flags
            .map(flag =>
              flag.endsWith('Z')
                ? `<path d="${flag}" fill="${color}" stroke="${color}" stroke-width="1.1" stroke-linejoin="round"/>`
                : `<path d="${flag}" fill="none" stroke="${color}" stroke-width="1.35" stroke-linecap="round"/>`,
            )
            .join('');
      return (
        `<g transform="translate(${x} 18)" data-key-barb="${kt}">${body}</g>` +
        `<text x="${x}" y="29" text-anchor="middle" fill="#cbd5e1" font-size="8.5" font-family="ui-sans-serif,system-ui,sans-serif">${label}</text>`
      );
    })
    .join('');
  // Hover-dial sample: face = wind barb colour, ring = gust barb colour, arrow downwind (wind from N points down S)
  const dialSample =
    '<g transform="translate(162 12)" data-key-hover-dial="">' +
    '<circle cx="0" cy="0" r="8" fill="#fde047" stroke="#0b1324" stroke-width="0.8"/>' +
    '<circle cx="0" cy="0" r="5.8" fill="#78ff78" stroke="#0b1324" stroke-width="0.8"/>' +
    '<path d="M0 -4.1L2.7 3.4L0 1.7L-2.7 3.4Z" transform="rotate(180)" fill="#0b1324"/>' +
    '</g>' +
    '<text x="162" y="29" text-anchor="middle" fill="#cbd5e1" font-size="8.5" font-family="ui-sans-serif,system-ui,sans-serif">hover</text>';
  return `<svg xmlns="${SVG_NS}" viewBox="0 0 184 32" width="184" height="32" class="wg-key-wind-svg" aria-hidden="true">${glyphs}${dialSample}</svg>`;
}

type KeyIcon = (content: string, width?: number) => string;
const item = (svg: string, label: string, title?: string) =>
  `<div class="wg-key-item"${title ? ` title="${escape(title)}"` : ''}>${svg}<div><strong>${escape(label)}</strong></div></div>`;

/** The More rows: the sky strip, the thin guide lines in their chart colour and dash, the launch wedge and, on DSM builds, the ground over trees and buildings. */
function renderKeyMore(icon: KeyIcon, usesDsm: boolean): string {
  const plot = '<rect x="2" y="2" width="28" height="18" rx="3" fill="var(--wg-plot)"/>';
  // Broken, overcast, and high cloud above the chart: the strip along the plot top, in the theme's sky fills.
  const sky = icon(
    `${plot}<path d="M2 5C2 3.3 3.3 2 5 2H11.3V7H2Z" fill="var(--wg-sky-bkn)"/>` +
    '<rect x="11.3" y="2" width="9.4" height="5" fill="var(--wg-sky-ovc)"/><path d="M11.3 7H20.7" stroke="#475569" stroke-opacity=".75" stroke-width=".9"/>' +
    '<path d="M20.7 2H27C28.7 2 30 3.3 30 5V7H20.7Z" fill="var(--wg-sky-high)"/><path d="M20.7 7H30" stroke="#e2e8f0" stroke-opacity=".62" stroke-width=".85" stroke-dasharray="4 3"/>',
  );
  const series = new Map(windgramSeriesDefinitions().map(([key, label, color, dash]) => [key, { label, color, dash }]));
  const guide = (key: string) => {
    const { label, color, dash } = series.get(key)!;
    return item(icon(`<path d="M1 11H31" stroke="${color}" stroke-width="1.5"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`), label);
  };
  // The axis wedge at launch height (.wg-launch).
  const launch = icon('<path d="M21 3V19" stroke="#94a3b8" stroke-width="1.2"/><path d="M13 6.5L21 11L13 15.5Z" fill="#2f9e57" stroke="#fff" stroke-linejoin="round"/>');
  // DSM builds: the chart's ground is the surface over trees and buildings.
  const dsmGround = icon(
    `${plot}<path d="M2 20V15H7V12.6A3.4 3.4 0 1 1 9 12.6V15H16V10H22V12.5H26V15H30V20Z" fill="#64748b" stroke="#e2e8f0" stroke-width="1" stroke-linejoin="round"/>`,
  );
  return item(sky, 'Sky cover') + guide('surfaceLclM') + guide('dryLiftTopM') + guide('thermalTopM') + guide('modelTerrainM') + item(launch, 'Launch') +
    (usesDsm ? item(dsmGround, 'Ground', 'Includes trees and buildings') : '');
}

const CLIMB_SHORT_LABELS = ['Marginal', 'Light', 'Moderate', 'Good', 'Strong', 'Booming'] as const;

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
  const icon = (content: string, width = 32) => `<svg xmlns="${SVG_NS}" viewBox="0 0 ${width} 22" width="${width}" height="22" aria-hidden="true">${content}</svg>`;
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
    const shortName = CLIMB_SHORT_LABELS[i] ?? label;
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
    `<path d="${CLOUD_PATH}" transform="translate(9.5 16.5) scale(.38)" fill="#f8fafc" stroke="#475569" stroke-width="1.6"/>` +
    '<line x1="2.5" x2="17" y1="16.2" y2="16.2" stroke="#64748b" stroke-width="1.5" stroke-linecap="round"/>' +
    `<path d="${CLOUD_PATH}" transform="translate(22.5 16.5) scale(.38)" fill="#64748b" stroke="#0f172a" stroke-width="1.9"/>` +
    '<line x1="14" x2="31" y1="16.2" y2="16.2" stroke="#0f172a" stroke-width="1.8" stroke-linecap="round"/>',
  );
  const cloudDeck = icon(
    `<rect x="2" y="2" width="28" height="18" rx="3" fill="var(--wg-plot)"/>` +
    '<rect x="4" y="8.2" width="8" height="2" rx="1" fill="#e2e8f0" fill-opacity=".52"/>' +
    '<rect x="16" y="8.2" width="10" height="2" rx="1" fill="#e2e8f0" fill-opacity=".52"/>' +
    '<path d="M2 15C8 13.5 15 13 30 14.2L30 20L2 20Z" fill="#f8fafc" fill-opacity=".68"/>',
  );
  // A storm hour: the bolt over the plot's top strip.
  const storm = icon(`<rect x="2" y="2" width="28" height="18" rx="3" fill="var(--wg-plot)"/><path d="${boltPath(16, 3, 14)}" fill="#ffd400" stroke="#262034" stroke-width="1.1" stroke-linejoin="round" paint-order="stroke"/>`);
  const ascentIcon = icon(
    `<rect x="2" y="2" width="28" height="18" rx="3" fill="var(--wg-plot)"/>` +
    `<rect x="2" y="12" width="28" height="6" fill="var(--wg-inversion)" fill-opacity=".75"/>` +
    '<ellipse cx="16" cy="6.5" rx="10" ry="3.2" fill="#38bdf8" fill-opacity=".42" stroke="none"/>',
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
    `<div class="wg-key-item">${lift}<div><strong>Top of lift</strong></div></div>` +
    `<div class="wg-key-item">${nativeLift}<div><strong>Model lift top</strong><span>Beyond map hours</span></div></div>` +
    `<div class="wg-key-item">${cumulus}<div><strong>Cu / OD</strong></div></div>` +
    (storms ? item(storm, 'Storm') : '') +
    `<div class="wg-key-item">${cloudDeck}<div><strong>Moisture</strong><span>RH ${CLOUD_SCT_RH_PERCENT} / ${CLOUD_BKN_RH_PERCENT} / ${CLOUD_RH_THRESHOLD_PERCENT}%</span></div></div>` +
    `<div class="wg-key-item">${ascentIcon}<div><strong>Ascent aloft</strong></div></div>` +
    `<div class="wg-key-item">${freezing}<div><strong>${escape(formatQuantity(0, 'temperature', undefined, system))}</strong></div></div>` +
    `<div class="wg-key-item">${missing}<div><strong>No data</strong></div></div>` +
    `</div>` +
    `<details class="wg-key-more"><summary>More</summary><div class="wg-key-grid">${renderKeyMore(icon, usesDsm)}</div></details>` +
    `</div>`
  );
}
