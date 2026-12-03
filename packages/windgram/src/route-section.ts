// The route cross-section: the Windgram's climb dome, top of lift, clouds and barbs along a route's distance.

import { climbDomePaths, resolveConvectiveEnvelope } from './windgram-climb.ts';
import { cloudGlyph } from './windgram-cloud-svg.ts';
import { WINDGRAM_HYBRID_SKY_COLOR } from './windgram-atmosphere.ts';
import { elevationTickMeters, mpsToKnots, roundedElevationLabel, svgNumber as fmt, unitLabel, type UnitSystem } from './windgram-format.ts';
import { barbShapeMarkup } from './windgram-glyphs.ts';
import { escapeMarkup as escape, missingDataPattern, svgText as text } from './windgram-markup.ts';
import { WINDGRAM_PRESENTATION } from './windgram-presentation.ts';
import { WINDGRAM_STABLE_COLOR } from './windgram-stability.ts';
import { heightToY, type WindgramScale } from './windgram-vertical.ts';
import { windBarbTierClass } from './windgram-wind-tiers.ts';
import { barbGeometry } from './wind-barb.ts';
import { adoptDocumentStyleSheet } from './style-registry.ts';
import windgramChartCss from './styles/windgram-chart.css?inline';

/** One forecast column along the route, read at the time a pilot gets there. */
export interface RouteSectionColumn {
  readonly atM: number;
  /** Ground under the column, m MSL; NaN unknown. */
  readonly groundM: number;
  readonly covered: boolean;
  readonly liftTopM: number | null;
  /** Parcel thermal top and condensation level, m MSL: the dome's depth and its cap. */
  readonly thermalTopM: number | null;
  readonly lclM: number | null;
  /** Cumulus base where the column forms cloud, else null. */
  readonly cloudBaseM: number | null;
  readonly overdeveloped: boolean;
  readonly wStarMps: number | null;
  readonly windFromDeg: number | null;
  readonly windMps: number | null;
  readonly hazard: boolean;
  /** Still loading: drawn as a shimmer that the column replaces when it lands. */
  readonly pending?: boolean;
}

export interface RouteSectionInput {
  readonly width: number;
  readonly height: number;
  readonly lengthM: number;
  readonly columns: readonly RouteSectionColumn[];
  /** Ground along the route: m MSL (NaN unknown) at `atM`. */
  readonly ground: readonly { readonly atM: number; readonly m: number }[];
  /** Turnpoints with their arrival time, e.g. "14:10". */
  readonly turnpoints: readonly { readonly atM: number; readonly time: string }[];
  readonly system: UnitSystem;
  readonly southern: boolean;
  /** Wind at several heights (m MSL) along the route; the boundary-layer barbs stand in until it arrives. */
  readonly winds?: readonly { readonly atM: number; readonly heightM: number; readonly fromDeg: number; readonly mps: number }[];
  /** Where along the route the sun sets, if it sets during the flight. */
  readonly sunsetAtM?: number | null;
}

/** Plot margins: height labels left, turnpoint times above, distance below. */
export const ROUTE_SECTION_MARGIN = { left: 40, right: 6, top: 17, bottom: 14 } as const;
/** Barbs at most this close across, and wind rows this close up the chart, px. */
const BARB_SPACING = 40, ROW_SPACING = 22, CLOUD_SPACING = 30, CLOUD_SCALE = 0.42;
/** The goal's chequered flag on its pole, 4 × 3 squares, to sit on the dark end mark. */
const GOAL_FLAG = '<path d="M-3.6-4.6V4.8" stroke="#fff" stroke-width="1.2" stroke-linecap="round"/><rect x="-3" y="-4.2" width="7.2" height="5.4" fill="#fff"/>'
  + '<path d="M-1.2-4.2h1.8v1.8h-1.8ZM2.4-4.2h1.8v1.8h-1.8ZM-3-2.4h1.8v1.8h-1.8ZM0.6-2.4h1.8v1.8h-1.8ZM-1.2-0.6h1.8v1.8h-1.8ZM2.4-0.6h1.8v1.8h-1.8Z" fill="#0b1b28"/>';
const BARB_STAFF = 16, BARB_INSET = BARB_STAFF + 6, ROOM_ABOVE_M = 700, HAZARD_BAND = 5, HAZARD_TOP = 15;
/** The axis ends on round heights, so a new hour or edit seldom moves it. */
const FLOOR_STEP_M = 250, TOP_STEP_M = 500;

/** Barbs at each height row and along the route, thinned to `ROW_SPACING` up and `BARB_SPACING` across, inside the plot. */
function windRows(winds: NonNullable<RouteSectionInput['winds']>, x: (atM: number) => number, y: (m: number) => number, scale: WindgramScale, left: number, plotRight: number, southern: boolean): string[] {
  const heights = [...new Set(winds.map(wind => wind.heightM))].sort((a, b) => a - b), rows = new Set<number>();
  let lastY = Infinity;
  for (const heightM of heights) {
    const at = y(heightM);
    if (at > scale.bottom - 8 || at < scale.top + 18 || lastY - at < ROW_SPACING) continue;
    rows.add(heightM); lastY = at;
  }
  const out: string[] = [], last = new Map<number, number>();
  for (const wind of winds) {
    if (!rows.has(wind.heightM)) continue;
    // Inset from the plot's edges, where a short route's few columns sit.
    const at = Math.min(plotRight - BARB_INSET, Math.max(left + BARB_INSET, x(wind.atM)));
    if (at - (last.get(wind.heightM) ?? -Infinity) < BARB_SPACING) continue;
    last.set(wind.heightM, at);
    const speedKt = mpsToKnots(wind.mps), geometry = barbGeometry(speedKt, wind.fromDeg, BARB_STAFF, southern);
    out.push(`<g transform="translate(${fmt(at)} ${fmt(y(wind.heightM))})" class="wg-barb-native ${windBarbTierClass(speedKt, true)}">${barbShapeMarkup(geometry)}</g>`);
  }
  return out;
}

/** Draws the section into `host`, installing the Windgram's chart sheet that styles it. */
export function mountRouteSection(host: HTMLElement, input: RouteSectionInput): void {
  adoptDocumentStyleSheet(host.ownerDocument, 'av-windgram-chart-style', windgramChartCss);
  host.innerHTML = routeSectionSvg(input);
}

/** The section's vertical scale: just under the lowest ground to a little above the highest lift or cloud, on round heights. */
function routeSectionScale(input: Pick<RouteSectionInput, 'height' | 'columns' | 'ground'>): WindgramScale {
  let low = Infinity, high = -Infinity;
  for (const { m } of input.ground) if (Number.isFinite(m)) { low = Math.min(low, m); high = Math.max(high, m); }
  for (const column of input.columns) for (const m of [column.liftTopM, column.cloudBaseM, column.cloudBaseM === null ? null : column.thermalTopM]) if (m !== null) high = Math.max(high, m);
  if (!Number.isFinite(low)) { low = 0; high = Math.max(high, 1000); }
  const floorM = Math.max(0, Math.floor((low - 50) / FLOOR_STEP_M) * FLOOR_STEP_M);
  const topM = Math.ceil(Math.max(high + ROOM_ABOVE_M, floorM + 1000) / TOP_STEP_M) * TOP_STEP_M;
  const top = ROUTE_SECTION_MARGIN.top, bottom = input.height - ROUTE_SECTION_MARGIN.bottom;
  return { anchors: [{ heightM: floorM, y: bottom, pressureHpa: null }, { heightM: topM, y: top, pressureHpa: null }], top, bottom, floorM, topM };
}

/** The section as an SVG document in the Windgram's classes and colours. */
export function routeSectionSvg(input: RouteSectionInput): string {
  const { width, height, lengthM, columns, system } = input, { left, right } = ROUTE_SECTION_MARGIN;
  const unitM = system === 'imperial' ? 1609.344 : 1000, unit = system === 'imperial' ? 'mi' : 'km';
  const scale = routeSectionScale(input), plotRight = width - right, plotW = plotRight - left;
  const x = (atM: number) => left + (lengthM > 0 ? atM / lengthM : 0) * plotW, y = (m: number) => heightToY(scale, m);
  const parts: string[] = [
    `<svg class="windgram windgram-hybrid route-section" width="${fmt(width)}" height="${fmt(height)}" viewBox="0 0 ${fmt(width)} ${fmt(height)}" role="img" aria-label="Climb, top of lift, cloud and wind along ${fmt(lengthM / unitM)} ${unit} of route">`,
    '<defs>',
    `<clipPath id="route-section-plot"><rect x="${left}" y="${scale.top}" width="${fmt(plotW)}" height="${fmt(scale.bottom - scale.top)}"/></clipPath>`,
    missingDataPattern('route-section-missing'),
    '<pattern id="route-section-hazard" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#ef4444"/><rect width="2.4" height="6" fill="#7f1d1d"/></pattern>',
    '</defs>',
    `<rect width="${fmt(width)}" height="${fmt(height)}" rx="6" fill="${WINDGRAM_STABLE_COLOR}"/>`,
    `<g clip-path="url(#route-section-plot)"><rect x="${left}" y="${scale.top}" width="${fmt(plotW)}" height="${fmt(scale.bottom - scale.top)}" fill="${WINDGRAM_HYBRID_SKY_COLOR}"/>`
  ];

  // Each column owns the span halfway to its neighbours.
  const span = (i: number): [number, number] => [
    i === 0 ? 0 : (columns[i - 1]!.atM + columns[i]!.atM) / 2,
    i === columns.length - 1 ? lengthM : (columns[i]!.atM + columns[i + 1]!.atM) / 2
  ];
  columns.forEach((column, i) => {
    if (column.covered) return;
    const [a, b] = span(i), box = `x="${fmt(x(a))}" y="${scale.top}" width="${fmt(Math.max(1, x(b) - x(a)))}" height="${fmt(scale.bottom - scale.top)}"`;
    parts.push(column.pending ? `<rect ${box} class="route-section-pending"/>` : `<rect ${box} fill="url(#route-section-missing)"><title>No data</title></rect>`);
  });

  for (const heightM of elevationTickMeters(scale.floorM, scale.topM, system, scale.bottom - scale.top)) {
    parts.push(`<line x1="${left}" x2="${fmt(plotRight)}" y1="${fmt(y(heightM))}" y2="${fmt(y(heightM))}" class="wg-grid"/>`);
  }
  for (const turnpoint of input.turnpoints) parts.push(`<line x1="${fmt(x(turnpoint.atM))}" x2="${fmt(x(turnpoint.atM))}" y1="${scale.top}" y2="${scale.bottom}" class="wg-hourline"/>`);

  // The climb dome, in the Windgram's bands.
  const envelopes = columns.map(column => Number.isFinite(column.groundM)
    ? resolveConvectiveEnvelope(column.groundM, column.liftTopM, column.thermalTopM, column.lclM, column.wStarMps) : null);
  const xs = columns.map(column => x(column.atM)), step = xs.length > 1 ? (xs.at(-1)! - xs[0]!) / (xs.length - 1) : plotW;
  const xAt = (t: number) => t <= 0 ? xs[0]! + t * step : t >= xs.length - 1 ? xs.at(-1)! + (t - xs.length + 1) * step : xs[Math.floor(t)]! + (t - Math.floor(t)) * (xs[Math.ceil(t)]! - xs[Math.floor(t)]!);
  for (const band of climbDomePaths(envelopes, xAt, scale, left, plotRight)) parts.push(`<path d="${escape(band.path)}" class="${band.className}"/>`);

  // Terrain, then the top of lift drawn as the Windgram draws it.
  const ground = input.ground.filter(point => Number.isFinite(point.m));
  if (ground.length) {
    parts.push(`<path d="M${fmt(x(ground[0]!.atM))} ${scale.bottom}${ground.map(point => `L${fmt(x(point.atM))} ${fmt(y(point.m))}`).join('')}L${fmt(x(ground.at(-1)!.atM))} ${scale.bottom}Z" class="route-section-ground"/>`);
  }
  const tol: string[] = [];
  let run: string[] = [];
  for (const column of columns) {
    const top = column.liftTopM;
    if (top === null) { if (run.length > 1) tol.push(`M${run.join('L')}`); run = []; continue; }
    run.push(`${fmt(x(column.atM))} ${fmt(y(top))}`);
  }
  if (run.length > 1) tol.push(`M${run.join('L')}`);
  if (tol.length) {
    const core = WINDGRAM_PRESENTATION.strokes.lift;
    parts.push(`<path d="${tol.join('')}" class="wg-tol-halo" stroke-width="${fmt(core + 1.9)}"/><path d="${tol.join('')}" class="wg-tol-core" stroke-width="${core}"><title>Top of usable lift</title></path>`);
  }
  // A hazard veils its stretch and bands it under the turnpoint marks: the climb there is not flyable.
  columns.forEach((column, i) => {
    if (!column.hazard) return;
    const [a, b] = span(i), w = fmt(Math.max(1, x(b) - x(a)));
    parts.push(`<g><title>Hazard</title><rect x="${fmt(x(a))}" y="${scale.top}" width="${w}" height="${fmt(scale.bottom - scale.top)}" class="route-section-veil"/>`
      + `<rect x="${fmt(x(a))}" y="${fmt(scale.top + HAZARD_TOP)}" width="${w}" height="${HAZARD_BAND}" fill="url(#route-section-hazard)"/></g>`);
  });

  // Cumulus and overdevelopment on their base, thinned to glyph spacing.
  let lastCloud = -Infinity;
  columns.forEach((column, i) => {
    const at = Math.min(plotRight - 12, Math.max(left + 12, x(column.atM)));
    if (column.cloudBaseM === null || at - lastCloud < CLOUD_SPACING) return;
    lastCloud = at;
    parts.push(cloudGlyph({
      hourIndex: i, x: at, y: y(column.cloudBaseM), baseM: column.cloudBaseM, topM: Math.max(column.cloudBaseM, column.thermalTopM ?? column.cloudBaseM),
      kind: 'potential', cumulus: true, regime: column.overdeveloped ? 'od' : 'cu'
    }, CLOUD_SCALE, system, true));
  });

  if (input.sunsetAtM != null && input.sunsetAtM >= 0 && input.sunsetAtM <= lengthM) {
    // After sunset the sky darkens: the line marks it, the veil covers the rest of the flight.
    const at = x(input.sunsetAtM);
    parts.push(`<g><title>Sunset</title><rect x="${fmt(at)}" y="${scale.top}" width="${fmt(Math.max(0, plotRight - at))}" height="${fmt(scale.bottom - scale.top)}" class="route-section-night"/>`
      + `<line x1="${fmt(at)}" x2="${fmt(at)}" y1="${scale.top}" y2="${scale.bottom}" class="route-section-sunset"/></g>`);
  }

  if (input.winds?.length) parts.push(...windRows(input.winds, x, y, scale, left, plotRight, input.southern));
  // Until the winds by height arrive: boundary-layer wind, one barb per column at barb spacing, halfway up the lift.
  let lastBarb = input.winds?.length ? Infinity : -Infinity;
  columns.forEach(column => {
    // Inset from the plot's edges, where a coarse model's few columns sit.
    const at = Math.min(plotRight - BARB_INSET, Math.max(left + BARB_INSET, x(column.atM)));
    if (column.windMps === null || column.windFromDeg === null || at - lastBarb < BARB_SPACING) return;
    lastBarb = at;
    const floor = Number.isFinite(column.groundM) ? column.groundM : scale.floorM, top = column.liftTopM ?? (scale.floorM + scale.topM) / 2;
    const speedKt = mpsToKnots(column.windMps), geometry = barbGeometry(speedKt, column.windFromDeg, BARB_STAFF, input.southern);
    parts.push(`<g transform="translate(${fmt(at)} ${fmt(y((floor + Math.max(floor, top)) / 2))})" class="wg-barb-native ${windBarbTierClass(speedKt, true)}"><title>Boundary-layer mean wind</title>${barbShapeMarkup(geometry)}</g>`);
  });
  parts.push('</g>');

  // Axes: heights left, turnpoints and their times above, distance below.
  for (const heightM of elevationTickMeters(scale.floorM, scale.topM, system, scale.bottom - scale.top)) {
    const at = y(heightM);
    if (at < scale.top + 6 || at > scale.bottom - 4) continue;
    parts.push(`<path d="M${left - 4} ${fmt(at)}h4" stroke="#fff" stroke-width="1"/>`, text(left - 6, at + 4, roundedElevationLabel(heightM, system), 'text-anchor="end" class="wg-axis-feet"'));
  }
  parts.push(text(4, 11, `${unitLabel('elevation', system)}`, 'class="wg-axis-unit"'));
  // Turnpoints as the map marks them: start ▶, numbers between, goal chequered; each with its arrival time above.
  input.turnpoints.forEach((turnpoint, i) => {
    const at = x(turnpoint.atM), last = input.turnpoints.length - 1, anchor = i === 0 ? 'start' : i === last ? 'end' : 'middle';
    parts.push(text(at, 12, turnpoint.time, `text-anchor="${anchor}" class="wg-hour"`));
    const mark = i === 0 ? `<circle r="6.5" class="route-section-end"/><path d="M-2.4-4.3L4.6 0-2.4 4.3Z" fill="#fff" stroke="#fff" stroke-width=".8" stroke-linejoin="round"/>`
      : i === last ? `<circle r="6.5" class="route-section-end"/>${GOAL_FLAG}`
        : `<circle r="6.5" class="route-section-tp"/>${text(0, 3.2, String(i), 'text-anchor="middle" class="route-section-tp-label"')}`;
    parts.push(`<g transform="translate(${fmt(Math.min(plotRight - 7, Math.max(left + 7, at)))} ${scale.top + 7})">${mark}</g>`);
  });
  const total = lengthM / unitM;
  const stepKm = [1, 2, 5, 10, 20, 50, 100].find(candidate => total / candidate <= Math.max(1, Math.floor(plotW / 70))) ?? 100;
  for (let d = stepKm; d < total - stepKm * 0.4; d += stepKm) parts.push(text(x(d * unitM), height - 3, `${d}`, 'text-anchor="middle" class="wg-axis-unit"'));
  parts.push(text(plotRight, height - 3, unit, 'text-anchor="end" class="wg-axis-unit"'));
  parts.push(`<rect x="${left}" y="${scale.top}" width="${fmt(plotW)}" height="${fmt(scale.bottom - scale.top)}" fill="none" stroke="#eeebff" stroke-width="1"/>`, '</svg>');
  return parts.join('');
}
