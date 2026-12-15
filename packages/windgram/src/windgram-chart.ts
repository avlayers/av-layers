import { outlookDayName } from '@av/client';
import { cappedPeakNetClimbMps, climbBandForNet, displayedWindSpeed } from '@av/contracts/units';
import { PRECIP_STORM } from '@av/contracts/wind-data';
import { cloudGlyph, skyCoverSpanSvg, thinDisplayedClouds } from './windgram-cloud-svg.ts';
import { CLOUD_BKN_RH_PERCENT, CLOUD_SCT_RH_PERCENT, hourPilotCeiling } from './windgram-clouds.ts';
import {
  compactLift,
  compassDegrees,
  convertQuantity,
  fahrenheitToCelsius,
  formatQuantity,
  knotsToMps,
  elevationTickMeters,
  roundedElevationLabel,
  svgNumber as fmt,
  unitLabel,
  type UnitSystem,
} from './windgram-format.ts';
import { airspaceLinesMarkup } from './windgram-airspace.ts';
import { barbShapeMarkup, boltPath, SNOWFLAKE_PATH, windBarbGlyph, windgramCloudScale } from './windgram-glyphs.ts';
import { displayedBarbs, layoutWindgramMarks, type PlacedTemperatureLabel } from './windgram-label-layout.ts';
import { escapeMarkup as escape, heightAxisHeader, liftChipMarkup, missingDataPattern, SVG_NS, svgText as text, tolPathMarkup } from './windgram-markup.ts';
import { panelContainingHour, panelShowsX, visiblePanelHourIndices } from './windgram-panels.ts';
import { hourSpans } from './windgram-hit-test.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { outlookBannerLabel } from './point-view-mode.ts';
import { heightToY } from './windgram-vertical.ts';
import { tile2x2Renderer } from './windgram-callout-tile.ts';
import { CLOUD_RH_THRESHOLD_PERCENT } from './windgram-sampling.ts';
import { visibleWindgramHourIndices } from './windgram-time-axis.ts';
import type { WindgramView } from './windgram-view.ts';
import { windBarbTierClass } from './windgram-wind-tiers.ts';

const DAY_BANNER_HIT = 24;
const identifier = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '-');
const temperature = (f: number, system: UnitSystem) => convertQuantity(fahrenheitToCelsius(f), 'temperature', system)!;
const barbSpeed = (knots: number, system: UnitSystem) => `${displayedWindSpeed(knotsToMps(knots), system)} ${unitLabel('wind', system)}`;

function renderTemperatureLabelsSvg(labels: readonly PlacedTemperatureLabel[]): string {
  return labels
    .map(
      ({ temperatureF, valueText, box, textX, textY, freezing }) =>
        `<g class="wg-temperature-label" data-temperature-f="${temperatureF}"><rect x="${fmt(box.x)}" y="${fmt(box.y)}" width="${box.width}" height="${box.height}" rx="2" class="wg-temperature-back"/>${text(textX, textY, valueText, `text-anchor="middle" class="wg-temperature${freezing ? ' wg-temperature-freezing' : ''}"`)}</g>`,
    )
    .join('');
}

function elevationTicks(view: WindgramView, system: UnitSystem): { y: number; label: string }[] {
  return elevationTickMeters(view.floorM, view.topM, system, view.plotHeight)
    .map(heightM => ({ y: heightToY(view, heightM), label: roundedElevationLabel(heightM, system) }))
    .filter(tick => tick.label !== '' && tick.y > view.top + 18 && tick.y < view.bottom - 6);
}

/** The storm bolt's height in the sky strip, chart units. */
const STORM_BOLT = 10;

/** The x of each shown hour where the map draws a bolt at the point (`storm-level` 2 or 3, alike). */
const stormHourXs = (view: WindgramView) =>
  [...(view.dayPanels?.length ? visiblePanelHourIndices(view.dayPanels, view.hours) : view.hours.keys())]
    .filter(i => (view.sourceHours[i]?.stormLevel ?? 0) >= PRECIP_STORM).map(i => view.hours[i]!.x);

const majorTick = (label: string) => Number(label.replace(/[^\d.-]/g, '')) % 1000 === 0;

function heightAxisLabels(view: WindgramView, system: UnitSystem) {
  return elevationTicks(view, system).map(tick =>
    `<path d="M${view.left - 5} ${fmt(tick.y)}h5" class="wg-tick" stroke="#fff" stroke-width="1"/>` +
    text(view.left - 9, tick.y + 4, tick.label, `text-anchor="end" class="wg-axis-feet"${majorTick(tick.label) ? ' data-major=""' : ''}`)).join('') + launchTick(view);
}

/**
 * A launch's elevation as a wedge pointing into the plot from the height axis, up to the plot's top. A launch below the
 * model ground sits on the chart floor.
 */
function launchTick(view: WindgramView): string {
  if (view.launchM == null || view.launchM > view.topM) return '';
  const y = heightToY(view, Math.max(view.floorM, view.launchM));
  return `<path class="wg-launch" d="M${fmt(view.left - 7)} ${fmt(y - 4.5)}L${fmt(view.left + 1)} ${fmt(y)}L${fmt(view.left - 7)} ${fmt(y + 4.5)}Z"/>`;
}

export function renderWindgramSvg(
  view: WindgramView,
  options: { idPrefix?: string; theme?: WindgramTheme } = {},
): string {
  const system = view.unitSystem;
  const theme = options.theme ?? 'paper';
  const chips = theme !== 'navy';
  const id = identifier(options.idPrefix ?? 'windgram');
  const right = view.left + view.plotWidth;
  const dayPanels = view.dayPanels;
  const stitched = Boolean(dayPanels && dayPanels.length > 0);
  const labelX = (x: number, panelLeft = view.left, panelRight = right) =>
    Math.max(panelLeft + 10, Math.min(panelRight - 10, x));
  const visibleHours = stitched
    ? new Set(dayPanels!.flatMap(panel => panel.visibleAxisIndices))
    : new Set(visibleWindgramHourIndices({
        hours: view.timeAxis.map(tick => ({ x: labelX(tick.x) })),
      }));
  const panelForX = (x: number) => dayPanels?.find(p => panelShowsX(p, x)) ?? null;

  const cloudScale = windgramCloudScale(view);
  const clouds = thinDisplayedClouds(view.clouds.filter(cloud => cloud.kind === 'potential' && cloud.cumulus), cloudScale, dayPanels, view.hours);
  const laidOut = layoutWindgramMarks(view, cloudScale, clouds,
    displayedBarbs(view, new Set(view.hours.map((_, i) => i))));
  const barbs = laidOut.barbs;
  const labels = stitched
    ? laidOut.labels.filter(({ box }) => !dayPanels!.some(p =>
        p.seamX !== null && box.x < p.seamX + p.seamWidth / 2 + 2 && box.x + box.width > p.seamX - p.seamWidth / 2 - 2))
    : laidOut.labels;
  const parts: string[] = [
    `<defs>` +
      `<clipPath id="${id}-plot"><rect x="${view.left}" y="${view.top}" width="${fmt(view.plotWidth)}" height="${fmt(view.plotHeight)}"/></clipPath>` +
      missingDataPattern(`${id}-missing`) +
      `<pattern id="${id}-cloud-sct" width="16" height="8" patternUnits="userSpaceOnUse"><rect x="1" y="1.4" width="6.2" height="2" rx="1" fill="#e2e8f0" fill-opacity=".38"/><rect x="9.2" y="5.1" width="5.4" height="2" rx="1" fill="#e2e8f0" fill-opacity=".32"/></pattern>` +
      `<pattern id="${id}-cloud-bkn" width="14" height="7" patternUnits="userSpaceOnUse"><rect x="0.5" y="0.9" width="9.4" height="2.3" rx="1.1" fill="#f1f5f9" fill-opacity=".50"/><rect x="3.8" y="4.2" width="9.4" height="2.3" rx="1.1" fill="#f1f5f9" fill-opacity=".46"/></pattern>` +
    `</defs>`,
    // The altitude axis in one group, which a panning host pins at its left edge (point-windgram.ts).
    `<g data-wg-axis=""><rect class="wg-frame" width="${fmt(view.width)}" height="${fmt(view.height)}" rx="6" fill="var(--wg-frame)"/>` +
      heightAxisHeader(view.left - 8, system, true) + heightAxisLabels(view, system) +
      text(view.left - 8, view.bottom + 28, `Gnd ${unitLabel('temperature', system)}`, 'text-anchor="end" class="wg-axis-unit"') + '</g>',
    `<g clip-path="url(#${id}-plot)"><rect class="wg-plot" x="${view.left}" y="${view.top}" width="${fmt(view.plotWidth)}" height="${fmt(view.plotHeight)}" fill="var(--wg-plot)"/>`,
  ];
  for (const field of view.fields) {
    const fieldTitle = field.className.startsWith('wg-inversion-')
      ? '<title>Inversion</title>'
      : field.className.startsWith('wg-wave-')
        ? '<title>Stable ascent</title>'
        : '';
    parts.push(
      `<path d="${escape(field.path)}" class="${escape(field.className)}" fill-rule="evenodd"${field.className === 'windgram-missing' ? ` fill="url(#${id}-missing)"` : ''}>${fieldTitle}</path>`,
    );
  }
  const firstData = view.hours[0], lastData = view.hours.at(-1);
  const uncovered = stitched
    ? dayPanels!.flatMap(panel => panel.uncoveredSpans)
    : firstData && lastData
      ? [
          { x: view.left, width: firstData.x - view.columnWidth / 2 - view.left },
          { x: lastData.x + view.columnWidth / 2, width: right - lastData.x - view.columnWidth / 2 },
        ].filter(span => span.width > 0.01)
      : view.timeAxis.length ? [{ x: view.left, width: view.plotWidth }] : [];
  for (const span of uncovered) {
    parts.push(
      `<rect x="${fmt(span.x)}" y="${view.top}" width="${fmt(span.width)}" height="${fmt(view.plotHeight)}" fill="url(#${id}-missing)" data-forecast-unavailable=""><title>No data</title></rect>`,
    );
  }

  for (const deck of view.cloudDeckFields ?? []) {
    const ovcAttr = deck.className === 'wg-cloud-deck-ovc' ? ' data-cloud-band="humidity"' : '';
    const fillAttr = deck.className === 'wg-cloud-deck-sct'
      ? ` fill="url(#${id}-cloud-sct)"`
      : deck.className === 'wg-cloud-deck-bkn'
        ? ` fill="url(#${id}-cloud-bkn)"`
        : '';
    const deckTitle = deck.className === 'wg-cloud-deck-ovc'
      ? `RH ≥ ${CLOUD_RH_THRESHOLD_PERCENT}%`
      : deck.className === 'wg-cloud-deck-bkn'
        ? `RH ${CLOUD_BKN_RH_PERCENT}–${CLOUD_RH_THRESHOLD_PERCENT}%`
        : `RH ${CLOUD_SCT_RH_PERCENT}–${CLOUD_BKN_RH_PERCENT}%`;
    parts.push(
      `<path d="${escape(deck.path)}" class="${escape(deck.className)}" fill-rule="evenodd"${fillAttr}${ovcAttr}><title>${escape(deckTitle)}</title></path>`,
    );
  }

  for (const hour of view.timeAxis) parts.push(`<line x1="${fmt(hour.x)}" x2="${fmt(hour.x)}" y1="${view.top}" y2="${fmt(view.bottom)}" class="wg-hourline"/>`);
  for (const tick of elevationTicks(view, system)) {
    parts.push(`<line x1="${view.left}" x2="${fmt(right)}" y1="${fmt(tick.y)}" y2="${fmt(tick.y)}" class="wg-grid"/>`);
  }
  if (view.airspace?.length && view.hours.length) {
    const source = new Map(view.sourceHours.map(hour => [hour.validAt, hour]));
    const at = (i: number, x = view.hours[i]!.x) => ({ x, hour: source.get(view.hours[i]!.validAt) });
    // A stitched chart runs one line per day panel, through its shown hours and flat out to its edges.
    const runs = stitched
      ? dayPanels!.map(panel => {
        const shown = view.hours.flatMap((hour, i) => i >= panel.startHourIndex && i <= panel.endHourIndex && panelShowsX(panel, hour.x) ? [i] : []);
        return shown.length ? [at(shown[0]!, panel.left), ...shown.map(i => at(i)), at(shown.at(-1)!, panel.left + panel.width)] : [];
      }).filter(run => run.length)
      : [[at(0, view.left), ...view.hours.map((_, i) => at(i)), at(view.hours.length - 1, right)]];
    parts.push(airspaceLinesMarkup(view, view.airspace, runs));
  }
  for (const series of view.series) {
    if (series.path) {
      if (series.key === 'usableLiftTopM') {
        parts.push(tolPathMarkup(series.path, view.presentation.strokes.lift, series.label));
      } else if (series.key === 'nativeUsableLiftTopM') {
        parts.push(
          `<path d="${escape(series.path)}" class="wg-tol-native" data-height-series="${escape(series.key)}"><title>${escape(series.label)}</title></path>`,
        );
      } else {
        parts.push(
          `<path d="${escape(series.path)}" fill="none" stroke="${escape(series.color)}" stroke-width="${series.key === 'usableLiftTopM' ? view.presentation.strokes.lift : 1}"${series.dash ? ` stroke-dasharray="${escape(series.dash)}"` : ''} opacity="${series.key === 'usableLiftTopM' ? 1 : 0.5}" data-height-series="${escape(series.key)}"><title>${escape(series.label)}</title></path>`,
        );
      }
    }
    if (series.key === 'usableLiftTopM') {
      const nodeRadius = stitched ? '2.8' : '3.4';
      view.hours.forEach((hour, i) => {
        const z = hour.usableLiftTopM;
        if (z === null) return;
        if (stitched) {
          const panel = panelContainingHour(dayPanels, i);
          if (!panel || !panelShowsX(panel, hour.x)) return;
        }
        parts.push(
          `<circle cx="${fmt(hour.x)}" cy="${fmt(heightToY(view, z))}" r="${nodeRadius}" class="wg-tol-node" data-map-lift-ceiling=""/>`,
        );
      });
    } else if (series.key === 'nativeUsableLiftTopM') {
      const nodeRadius = stitched ? '2.5' : '3.0';
      view.hours.forEach((hour, i) => {
        if (hour.usableLiftTopM !== null) return;
        if (stitched) {
          const panel = panelContainingHour(dayPanels, i);
          if (!panel || !panelShowsX(panel, hour.x)) return;
        }
        const z = view.sourceHours[i]?.nativeUsableLiftTopM ?? null;
        if (z !== null && z >= view.floorM && z <= view.topM) {
          parts.push(
            `<circle cx="${fmt(hour.x)}" cy="${fmt(heightToY(view, z))}" r="${nodeRadius}" class="wg-tol-native-node" data-native-lift-ceiling=""><title>${escape(series.label)}</title></circle>`,
          );
        }
      });
    }
  }
  for (const contour of view.contours) {
    parts.push(
      `<path d="${escape(contour.path)}" class="${contour.temperatureF === 32 ? 'wg-isotherm-freezing' : 'wg-isotherm'}" data-temperature-f="${contour.temperatureF}"/>`,
    );
  }
  for (const barb of barbs) {
    const geometry = windBarbGlyph(barb, view.presentation);
    const tierClass = windBarbTierClass(barb.speedKt);
    const reference = barb.surface
      ? `${formatQuantity(10, 'elevation', undefined, system)} AGL`
      : `${formatQuantity(barb.heightM, 'elevation', undefined, system)} MSL`;
    const windLabel = geometry.calm ? 'Calm' : `${barbSpeed(barb.speedKt, system)} from ${compassDegrees(barb.directionDeg)}`;
    const title = `${windLabel} · ${reference}`;
    const shape = barbShapeMarkup(geometry);
    parts.push(
      `<g transform="translate(${fmt(barb.x)} ${fmt(barb.y)})" class="${barb.interpolated ? 'wg-barb-interpolated' : 'wg-barb-native'} ${tierClass}" data-wind-source="${barb.interpolated ? 'interpolated' : 'native'}"><title>${escape(title)}</title>${shape}</g>`,
    );
  }
  parts.push(renderTemperatureLabelsSvg(labels));
  for (const freeze of view.freezing) {
    parts.push(
      `<path d="${SNOWFLAKE_PATH}" transform="translate(${fmt(freeze.x)} ${fmt(freeze.y)})" class="wg-freezing-mark"><title>Lowest freezing level · ${formatQuantity(0, 'temperature', undefined, system)}</title></path>`,
    );
  }
  for (const cloud of clouds) parts.push(cloudGlyph(cloud, cloudScale, system));
  const storms = stormHourXs(view);
  for (const span of view.skyCoverSpans ?? []) parts.push(skyCoverSpanSvg(span, view, storms));
  for (const x of storms) parts.push(`<path d="${boltPath(x, view.top, STORM_BOLT)}" class="wg-storm-bolt"><title>Storm</title></path>`);
  if (stitched) {
    for (const panel of dayPanels!) {
      if (panel.seamX !== null && panel.seamWidth > 0) {
        parts.push(
          `<g class="wg-night-seam" data-night-seam=""><title>Overnight hours folded</title>` +
          `<rect x="${fmt(panel.seamX - panel.seamWidth / 2)}" y="${view.top}" width="${fmt(panel.seamWidth)}" height="${fmt(view.plotHeight)}" class="wg-night-seam-fill"/>` +
          `<line x1="${fmt(panel.seamX)}" x2="${fmt(panel.seamX)}" y1="${view.top}" y2="${fmt(view.bottom)}" class="wg-night-seam-line"/>` +
          `<text x="${fmt(panel.seamX)}" y="${fmt(view.top + 11.5)}" text-anchor="middle" class="wg-night-seam-moon">☾</text>` +
          `</g>`,
        );
      }
    }
  }
  parts.push('</g>');
  parts.push(`<rect x="${view.left}" y="${view.top}" width="${fmt(view.plotWidth)}" height="${fmt(view.plotHeight)}" fill="none" stroke="var(--wg-edge)" stroke-width="1"/>`);
  if (stitched) {
    for (const panel of dayPanels!) {
      const pillX = panel.left + 1.5;
      const pillW = Math.max(16, panel.width - 3);
      const pillCx = pillX + pillW / 2;
      const outlook = panel.outlook !== null;
      const classes = `wg-day-banner${panel.isSelectedDay ? ' is-selected' : ''}${panel.isBestDay ? ' is-best' : ''}${outlook ? ' is-outlook' : ''}`;
      const [pillTitle, change] = outlook ? outlookBannerLabel(panel.dateKey, pillW, panel.change?.figures) : [`${panel.isBestDay ? '▲ ' : ''}${panel.label}`, ''];
      const name = outlook ? `${outlookDayName(panel.dateKey, panel.outlook!)}${panel.change ? `, ${panel.change.was}` : ''}` : `${panel.label}${panel.isBestDay ? ' · best day' : ''}`;
      parts.push(
        `<g class="${classes}" data-windgram-day="${escape(panel.dateKey)}" role="button" tabindex="0" aria-label="${escape(`Zoom to ${name}`)}">` +
        `<title>${escape(name)}</title>` +
        // The pill is 14 tall; its column's top 24 (WCAG 2.5.8) takes its taps.
        `<rect x="${fmt(panel.left)}" y="0" width="${fmt(panel.width)}" height="${DAY_BANNER_HIT}" fill="transparent" class="wg-day-banner-hit"/>` +
        `<rect x="${fmt(pillX)}" y="2.5" width="${fmt(pillW)}" height="14" rx="4.5" class="wg-day-banner-pill"/>` +
        `<text x="${fmt(pillCx)}" y="12.2" text-anchor="middle" class="wg-day-banner-label">${escape(pillTitle)}${change && `<tspan class="wg-day-banner-change">${escape(change)}</tspan>`}</text>` +
        `</g>`,
      );
      if (panel.seamX !== null) {
        parts.push(`<line x1="${fmt(panel.seamX)}" x2="${fmt(panel.seamX)}" y1="${fmt(view.bottom)}" y2="${fmt(view.bottom + 28)}" class="wg-night-seam-line"/>`);
      }
    }
  }
  // The time track: where a tap picks the hour, under the hour labels; the selected hour's pill rides it like the rail's thumb.
  for (const span of hourSpans(view, stitched ? visiblePanelHourIndices(dayPanels!, view.hours) : [])) {
    parts.push(`<rect x="${fmt(span.left)}" y="${fmt(view.bottom + 3.5)}" width="${fmt(span.right - span.left)}" height="16" rx="8" class="wg-time-track" pointer-events="none"/>`);
  }
  for (const [axisIndex, tick] of view.timeAxis.entries()) {
    const hour = tick.hourIndex === null ? null : view.hours[tick.hourIndex];
    parts.push(`<line x1="${fmt(tick.x)}" x2="${fmt(tick.x)}" y1="${fmt(view.bottom)}" y2="${fmt(view.bottom + 5)}" stroke="#fff"/>`);
    if (!visibleHours.has(axisIndex)) continue;
    const panel = stitched ? panelForX(tick.x) : null;
    const x = panel ? labelX(tick.x, panel.left, panel.left + panel.width) : labelX(tick.x);
    // An outlook column's lift figure sits on whole m/s or 100 ft/min, marked `~`, and is muted.
    const outlook = tick.hourIndex !== null && view.sourceHours[tick.hourIndex]?.outlook === true;
    const source = tick.hourIndex === null ? null : view.sourceHours[tick.hourIndex];
    const peak = source && source.mapLift.msl?.status !== 'no-usable-lift' ? cappedPeakNetClimbMps(
      source.thermalVelocityMps, source.mapLift.mslM, source.mapLift.agl?.value ?? null, hourPilotCeiling(source)?.baseM ?? null,
    ) : null;
    const lift = convertQuantity(peak, 'lift', system), step = system === 'metric' ? 1 : 100;
    const liftStr = lift === null ? '—' : outlook ? `~${compactLift(Math.round(lift / step) * step, system)}` : compactLift(lift, system);
    const liftY = stitched ? 41.5 : 31;
    const chip = chips ? liftChipMarkup(x, liftY, climbBandForNet(peak), liftStr) : null;
    parts.push(text(x, stitched ? 28 : 16, tick.label, `text-anchor="middle" class="wg-hour wg-hour-top${stitched ? ' wg-hour-stitched' : ''}"`));
    if (outlook) parts.push('<g class="wg-lift-outlook">');
    if (chip) parts.push(chip.markup);
    parts.push(text(x, liftY, liftStr, `text-anchor="middle" class="wg-lift${stitched ? ' wg-lift-stitched' : ''}"${chip ? ` data-ink="${chip.ink}"` : ''}`));
    if (outlook) parts.push('</g>');
    parts.push(text(x, view.bottom + 15, tick.label, `text-anchor="middle" class="wg-hour${stitched ? ' wg-hour-stitched' : ''}"`));
    parts.push(
      text(
        x,
        view.bottom + 28,
        hour?.temperatureF == null ? '—' : `${Math.round(temperature(hour.temperatureF, system))}°`,
        `text-anchor="middle" class="wg-surface-temp${stitched ? ' wg-hour-stitched' : ''}"`,
      ),
    );
  }
  const fineGroundM = view.sourceHours.reduce<number | null>(
    (found, h) => found ?? h.fineTerrainM ?? null,
    null,
  );
  const modelGroundM = view.sourceHours.reduce<number | null>(
    (found, h) => found ?? h.modelTerrainM ?? null,
    null,
  );
  const groundPrefix = fineGroundM !== null
    ? `Ground ${formatQuantity(fineGroundM, 'elevation', undefined, system)} MSL${view.width >= 380 && modelGroundM !== null && Math.abs(fineGroundM - modelGroundM) >= 15 ? ` (model ${formatQuantity(modelGroundM, 'elevation', undefined, system)})` : ''} · `
    : modelGroundM !== null
      ? `Model ground ${formatQuantity(modelGroundM, 'elevation', undefined, system)} MSL · `
      : '';
  parts.push(text(view.width / 2, view.bottom + 41,
    `${groundPrefix}Wind ${unitLabel('wind', system)} · temperature ${unitLabel('temperature', system)}${view.isUtcFallback ? ' · UTC' : ''}`,
    'text-anchor="middle" class="wg-axis-unit wg-footer"'));
  parts.push(
    '<g class="wg-inspector" data-windgram-cursor="" visibility="hidden" aria-hidden="true">' +
    '<line data-cursor-vertical-halo=""/><line data-cursor-horizontal-halo=""/>' +
    '<line data-cursor-vertical=""/><line data-cursor-horizontal=""/>' +
    '<circle data-cursor-tol-ring="" r="6.5" visibility="hidden"/>' +
    '<circle data-cursor-point-halo="" r="7"/>' +
    '<circle data-cursor-point="" r="7"/>' +
    '<g data-cursor-readout="">' +
    tile2x2Renderer.renderSvg() +
    '<g data-cursor-airspace=""></g></g></g>',
  );
  const first = view.timeAxis[0], last = view.timeAxis.at(-1)!;
  const dayDesc = stitched ? ` (${dayPanels!.map(p => p.label).join(', ')})` : '';
  const coverage = uncovered.length && firstData && lastData ? ` Forecast available ${firstData.label}–${lastData.label}; hatched hours unavailable.` : !view.hours.length ? ' Daylight forecast unavailable in this run.' : '';
  const description = `Windgram${dayDesc}${first ? ` ${first.label}–${last.label}` : ''}.${coverage} Height ${unitLabel('elevation', system)} MSL. Wind feathers kt (${unitLabel('wind', system)} readout). Temperature ${unitLabel('temperature', system)}. Lift ${unitLabel('lift', system)}. Dashed moisture bands mark inferred RH ${CLOUD_SCT_RH_PERCENT}–<${CLOUD_RH_THRESHOLD_PERCENT}%; solid frosted bands mark RH ≥ ${CLOUD_RH_THRESHOLD_PERCENT}%; cloud icons mark cumulus and overdevelopment base; top strip marks model sky-cover shade${storms.length ? ' and storm hours with a bolt' : ''}. Dark hatching marks unavailable hours or vertical heights. The haloed curve shows map usable lift.${view.airspace?.length ? ' Lines mark airspace floors (solid) and ceilings (dashed).' : ''}`;
  return `<svg xmlns="${SVG_NS}" width="${fmt(view.width)}" height="${fmt(view.height)}" viewBox="0 0 ${fmt(view.width)} ${fmt(view.height)}" role="img" aria-label="Wind, temperature and clouds by hour and altitude" aria-describedby="${id}-description" class="windgram${stitched ? ' windgram-stitched' : ''}" data-wg-theme="${theme}"><desc id="${id}-description">${escape(description)}</desc>${parts.join('\n')}</svg>`;
}
