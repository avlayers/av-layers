// The route cross-section: the Windgram's climb dome, top of lift, clouds, sky cover and barbs along a route's
// distance, with the Windgram's rows (times and Lift w* above, distance and ground temperature below) and its cursor.

import { isHazard, type RouteSampleValues } from '@av/client';
import { shownClearanceM, updraftClimbBand } from '@av/contracts/units';
import { climbDomePaths, resolveConvectiveEnvelope } from './windgram-climb.ts';
import { cloudGlyph, skyCoverSpanSvg } from './windgram-cloud-svg.ts';
import { appendSkyCoverSpan, CU_TOP_REACH_M, HIGH_ONLY_LOW_CLOUD_PERCENT, skyCoverTier, type SkyCoverSpan } from './windgram-clouds.ts';
import { compactLift, convertQuantity, elevationTickMeters, formatQuantity, mpsToKnots, roundedElevationLabel, svgNumber as fmt, unitLabel, type UnitSystem } from './windgram-format.ts';
import { barbShapeMarkup } from './windgram-glyphs.ts';
import { escapeMarkup as escape, heightAxisHeader, liftChipMarkup, missingDataPattern, svgText as text, tolPathMarkup } from './windgram-markup.ts';
import { WINDGRAM_PRESENTATION } from './windgram-presentation.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { heightToY, yToHeight, type WindgramScale } from './windgram-vertical.ts';
import { windBarbTierClass } from './windgram-wind-tiers.ts';
import { barbGeometry } from './wind-barb.ts';
import { tile2x2Renderer } from './windgram-callout-tile.ts';
import './styles/windgram-chart.css';
import './styles/windgram-callout-tile.css';
import { createRouteCursor, reached, type RouteCursor } from './route-section-cursor.ts';
import { routeAirspaceMarkup, type RouteAirspace } from './windgram-airspace.ts';

export type { RouteAirspace } from './windgram-airspace.ts';

/** One forecast column along the route: the route's values at the time a pilot gets there. */
export type RouteSectionColumn = RouteSampleValues & {
  readonly atM: number;
  /** Ground under the column, m MSL; NaN unknown. */
  readonly groundM: number;
  /** The pilot's arrival here, e.g. "14:10". */
  readonly time?: string;
  /** Still loading: drawn as a shimmer that the column replaces when it lands. */
  readonly pending?: boolean;
  readonly parent?: { label: string; warning: boolean };
};

/** Wind at one height (m MSL) over one point of the route. */
export interface RouteSectionWind { readonly atM: number; readonly heightM: number; readonly fromDeg: number; readonly mps: number }

export interface RouteSectionInput {
  readonly width: number;
  readonly height: number;
  readonly lengthM: number;
  readonly columns: readonly RouteSectionColumn[];
  /** Ground along the route: m MSL (NaN unknown) at `atM`. */
  readonly ground: readonly { readonly atM: number; readonly m: number }[];
  /** The lowest ground near each `ground` entry, where it differs (the ground drawn is the highest): airspace reach and surface tests read it. */
  readonly groundLow?: readonly { readonly atM: number; readonly m: number }[];
  /** Turnpoints with their arrival time, e.g. "14:10". */
  readonly turnpoints: readonly { readonly atM: number; readonly time: string }[];
  readonly system: UnitSystem;
  readonly southern: boolean;
  /** Wind at several heights along the route; the boundary-layer barbs stand in until it arrives. */
  readonly winds?: readonly RouteSectionWind[];
  /** Where along the route the sun sets, if it sets during the flight. */
  readonly sunsetAtM?: number | null;
  /** Where the pilot stops making progress: turnpoints past it read `—` and its boundary-layer barbs stop there. */
  readonly unreachedAtM?: number | null;
  /** Whether `unreachedAtM` itself is unreachable. Defaults to false. */
  readonly unreachedInclusive?: boolean;
  /** Where the ceiling comes closest to the ground, as the route's head reads it: the place, its ground (m MSL) and the room, m. */
  readonly crux?: { readonly atM: number; readonly groundM: number; readonly clearanceM: number } | null;
  readonly theme?: WindgramTheme;
  /** Airspace along the route while the map's airspace switch is on. */
  readonly airspace?: readonly RouteAirspace[];
  /** Stretches (`[fromM, toM]`) whose airspace failed to load: unknown, not clear. */
  readonly airspaceUnknown?: readonly (readonly [number, number])[];
}

/** Plot margins, as the Windgram lays them out: heights and the row names left, times and Lift w* above, distance and ground temperature below. */
const ROUTE_SECTION_MARGIN = { left: 54, right: 8, top: 46, bottom: 33 } as const;
/** Height of the strip marking airspace that failed to load, px. */
const UNKNOWN_BAND = 8;
/** Barbs at most this close across, and wind rows this close up the chart, px. */
const BARB_SPACING = 40, ROW_SPACING = 22, CLOUD_SPACING = 30, CLOUD_SCALE = 0.42, LABEL_SPACING = 46;
/** The goal's chequered flag on its pole, 4 × 3 squares, to sit on the dark end mark. */
const GOAL_FLAG = '<path d="M-3.6-4.6V4.8" stroke="#fff" stroke-width="1.2" stroke-linecap="round"/><rect x="-3" y="-4.2" width="7.2" height="5.4" fill="#fff"/>'
  + '<path d="M-1.2-4.2h1.8v1.8h-1.8ZM2.4-4.2h1.8v1.8h-1.8ZM-3-2.4h1.8v1.8h-1.8ZM0.6-2.4h1.8v1.8h-1.8ZM-1.2-0.6h1.8v1.8h-1.8ZM2.4-0.6h1.8v1.8h-1.8Z" fill="#0b1b28"/>';
const BARB_STAFF = 16, BARB_INSET = BARB_STAFF + 6, ROOM_ABOVE_M = 700, HAZARD_BAND = 5, SKY_STRIP = 9.5;
/** The axis ends on round heights, so a new hour or edit seldom moves it. */
const FLOOR_STEP_M = 250, TOP_STEP_M = 500;
/** Rain under this (mm/h) is a trace, not drawn. */
const RAIN_MM_HR = 0.1;

/** Where things sit on the chart: the scale, distance to x, height to y, and the ground between samples. */
export interface RouteSectionLayout {
  readonly scale: WindgramScale;
  readonly left: number;
  readonly right: number;
  readonly x: (atM: number) => number;
  readonly y: (m: number) => number;
  readonly heightAt: (y: number) => number;
  /** Ground (m MSL, NaN unknown) at `atM`, between the ground samples. */
  readonly groundAt: (atM: number) => number;
  /** Each column's span along the route, m: halfway to its neighbours. */
  readonly span: (index: number) => readonly [number, number];
}

/** Draws the section into `host` and returns its cursor.
 * @public Loaded by `import('@av/windgram/route-section')` in the preview's route profile. */
export function mountRouteSection(host: HTMLElement, input: RouteSectionInput): RouteCursor {
  const layout = routeSectionLayout(input);
  host.innerHTML = routeSectionSvg(input, layout);
  const rows = host.querySelector('[data-cursor-airspace]');
  let shown = '';
  return createRouteCursor(host.querySelector('svg'), input, layout, markup => { if (rows && markup !== shown) rows.innerHTML = shown = markup; });
}

/** The section's vertical scale: just under the lowest ground to a little above the highest ground, crux, lift or cloud base (cumulus tops count at most `CU_TOP_REACH_M` above it), on round heights. */
function routeSectionScale(input: Pick<RouteSectionInput, 'height' | 'columns' | 'ground' | 'crux'>): WindgramScale {
  let low = Infinity, high = input.crux?.groundM ?? -Infinity;
  for (const { m } of input.ground) if (Number.isFinite(m)) { low = Math.min(low, m); high = Math.max(high, m); }
  for (const { liftMslM, cloudBaseM, thermalTopM } of input.columns) {
    const cuTopM = cloudBaseM === null || thermalTopM === null ? null : Math.min(thermalTopM, cloudBaseM + CU_TOP_REACH_M);
    for (const m of [liftMslM, cloudBaseM, cuTopM]) if (m !== null) high = Math.max(high, m);
  }
  if (!Number.isFinite(low)) { low = 0; high = Math.max(high, 1000); }
  const floorM = Math.max(0, Math.floor((low - 50) / FLOOR_STEP_M) * FLOOR_STEP_M);
  const topM = Math.ceil(Math.max(high + ROOM_ABOVE_M, floorM + 1000) / TOP_STEP_M) * TOP_STEP_M;
  const top = ROUTE_SECTION_MARGIN.top, bottom = Math.max(top + 40, input.height - ROUTE_SECTION_MARGIN.bottom);
  return { top, bottom, floorM, topM };
}

export function routeSectionLayout(input: RouteSectionInput): RouteSectionLayout {
  const { width, lengthM, columns } = input, { left } = ROUTE_SECTION_MARGIN, right = width - ROUTE_SECTION_MARGIN.right;
  const scale = routeSectionScale(input), plotW = Math.max(1, right - left);
  const groundAt = (atM: number) => {
    const hi = input.ground.findIndex(point => point.atM >= atM);
    const b = input.ground[hi] ?? input.ground.at(-1);
    if (!b || !Number.isFinite(b.m)) return NaN;
    if (hi <= 0 || b.atM === atM) return b.m;
    const a = input.ground[hi - 1]!;
    return Number.isFinite(a.m) ? a.m + (b.m - a.m) * (atM - a.atM) / (b.atM - a.atM) : NaN;
  };
  return {
    scale, left, right, groundAt,
    x: atM => left + (lengthM > 0 ? atM / lengthM : 0) * plotW,
    y: m => heightToY(scale, m),
    heightAt: y => yToHeight(scale, y),
    span: i => [
      i === 0 ? 0 : (columns[i - 1]!.atM + columns[i]!.atM) / 2,
      i === columns.length - 1 ? lengthM : (columns[i]!.atM + columns[i + 1]!.atM) / 2
    ]
  };
}

/** Barbs at each height row and along the route, thinned to `ROW_SPACING` up and `BARB_SPACING` across, inside the plot and above the ground. */
function windRows(winds: readonly RouteSectionWind[], layout: RouteSectionLayout, southern: boolean): string[] {
  const { x, y, scale, left, right, groundAt } = layout;
  const heights = [...new Set(winds.map(wind => wind.heightM))].sort((a, b) => a - b), rows = new Set<number>();
  let lastY = Infinity;
  for (const heightM of heights) {
    const at = y(heightM);
    if (at > scale.bottom - 8 || at < scale.top + SKY_STRIP + 10 || lastY - at < ROW_SPACING) continue;
    rows.add(heightM); lastY = at;
  }
  const out: string[] = [], last = new Map<number, number>();
  for (const wind of winds) {
    if (!rows.has(wind.heightM)) continue;
    // Inset from the plot's edges, where a short route's few columns sit.
    const at = Math.min(right - BARB_INSET, Math.max(left + BARB_INSET, x(wind.atM)));
    if (at - (last.get(wind.heightM) ?? -Infinity) < BARB_SPACING) continue;
    // Never in the ground: the barb's staff and feathers clear the terrain under it.
    const ground = groundAt(wind.atM);
    if (Number.isFinite(ground) && y(wind.heightM) > y(ground) - 14) continue;
    last.set(wind.heightM, at);
    const speedKt = mpsToKnots(wind.mps), geometry = barbGeometry(speedKt, wind.fromDeg, BARB_STAFF, southern);
    out.push(`<g transform="translate(${fmt(at)} ${fmt(y(wind.heightM))})" class="wg-barb-native ${windBarbTierClass(speedKt)}">${barbShapeMarkup(geometry)}</g>`);
  }
  return out;
}

/** Positions for the time, Lift and ground rows: every turnpoint, then columns between them at label spacing. */
function labelSlots(input: RouteSectionInput, layout: RouteSectionLayout): { x: number; atM: number; time: string; column: RouteSectionColumn | null }[] {
  const { x, left, right } = layout, kept: { x: number; atM: number; time: string; column: RouteSectionColumn | null }[] = [];
  // A reached turnpoint reads only reached columns.
  const nearest = (atM: number) => input.columns.reduce<RouteSectionColumn | null>((best, column) => reached(input, column.atM) && (!best || Math.abs(column.atM - atM) < Math.abs(best.atM - atM)) ? column : best, null);
  const fits = (at: number) => kept.every(slot => Math.abs(slot.x - at) >= LABEL_SPACING);
  const clampX = (at: number) => Math.min(right - 14, Math.max(left + 14, at));
  for (const turnpoint of input.turnpoints) {
    const at = clampX(x(turnpoint.atM));
    if (fits(at)) kept.push({ x: at, atM: turnpoint.atM, time: turnpoint.time, column: reached(input, turnpoint.atM) ? nearest(turnpoint.atM) : null });
  }
  for (const column of input.columns) {
    const at = clampX(x(column.atM));
    if (column.time && fits(at)) kept.push({ x: at, atM: column.atM, time: column.time, column });
  }
  return kept.sort((a, b) => a.x - b.x);
}

/** Broken and overcast sky along the route, as the Windgram's top strip draws it; high cloud alone is marked as such. */
function skyCover(input: RouteSectionInput, layout: RouteSectionLayout): SkyCoverSpan[] {
  const spans: SkyCoverSpan[] = [];
  input.columns.forEach((column, i) => {
    const pct = column.cloudCoverPercent, tier = pct === null || !column.covered ? null : skyCoverTier(pct);
    if (!tier) return;
    const highLevelOnly = column.lowCloudPercent !== null && column.lowCloudPercent < HIGH_ONLY_LOW_CLOUD_PERCENT && !column.overdeveloped && column.cloudBaseM === null;
    const [a, b] = layout.span(i), x0 = layout.x(a);
    appendSkyCoverSpan(spans, { x: x0, width: layout.x(b) - x0, tier, coverPercent: pct!, ...(highLevelOnly ? { highLevelOnly: true } : {}) });
  });
  return spans;
}

/** Width of the crux pill around `label`, px. */
const cruxWidth = (label: string): number => label.length * 6.2 + 8;

/** The crux's clearance on a dark pill from `left`, centred on `y`. */
function cruxLabel(left: number, y: number, label: string): string {
  const width = cruxWidth(label);
  return `<rect x="${fmt(left)}" y="${fmt(y - 7.5)}" width="${fmt(width)}" height="15" rx="4" class="route-section-crux-back"/>`
    + text(left + width / 2, y + 3.8, label, 'text-anchor="middle" class="route-section-crux-label"');
}

/** The section as an SVG document in the Windgram's classes and colours. */
export function routeSectionSvg(input: RouteSectionInput, layout = routeSectionLayout(input)): string {
  const { width, height, lengthM, columns, system } = input, { scale, left, right, x, y } = layout;
  const theme = input.theme ?? 'paper', chips = theme !== 'navy';
  const unitM = system === 'imperial' ? 1609.344 : 1000, unit = system === 'imperial' ? 'mi' : 'km';
  const plotW = right - left, plotH = scale.bottom - scale.top;
  const parts: string[] = [
    `<svg class="windgram windgram-hybrid windgram-compact route-section" data-wg-theme="${theme}" width="${fmt(width)}" height="${fmt(height)}" viewBox="0 0 ${fmt(width)} ${fmt(height)}" role="img" aria-label="Climb, top of lift, cloud and wind along ${fmt(lengthM / unitM)} ${unit} of route">`,
    '<defs>',
    `<clipPath id="route-section-plot"><rect x="${left}" y="${scale.top}" width="${fmt(plotW)}" height="${fmt(plotH)}"/></clipPath>`,
    missingDataPattern('route-section-missing'),
    '<pattern id="route-section-hazard" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#ef4444"/><rect width="2.4" height="6" fill="#7f1d1d"/></pattern>',
    // Grey dots on the paper, in the no-data hatch's ink: unknown, not a zone (whose lines are airspace blue).
    '<pattern id="route-section-airspace-unknown" width="5" height="8" patternUnits="userSpaceOnUse"><rect width="5" height="8" fill="var(--wg-plot)"/><circle cx="2.5" cy="4" r="1.4" fill="#77758f"/></pattern>',
    '<pattern id="route-section-airspace-ctl" class="wg-as" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill="var(--wg-as)" fill-opacity="0.12"/><path d="M2 0V7" stroke="var(--wg-plot)" stroke-opacity="0.45" stroke-width="2.5"/><path d="M2 0V7" stroke="var(--wg-as)" stroke-opacity="0.7" stroke-width="1.3"/></pattern>',
    '<pattern id="route-section-airspace-nogo" class="wg-as" data-nogo="" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="6" height="6" fill="var(--wg-as)" fill-opacity="0.18"/><path d="M2 0V6" stroke="var(--wg-plot)" stroke-opacity="0.5" stroke-width="2.6"/><path d="M2 0V6" stroke="var(--wg-as)" stroke-opacity="0.82" stroke-width="1.45"/></pattern>',
    '<pattern id="route-section-airspace-caution" class="wg-as" data-caution="" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="10" height="10" fill="var(--wg-as)" fill-opacity="0.08"/><path d="M2 0V10" stroke="var(--wg-plot)" stroke-opacity="0.45" stroke-width="2.4"/><path d="M2 0V10" stroke="var(--wg-as)" stroke-opacity="0.72" stroke-width="1.2"/></pattern>',
    '<pattern id="route-section-rain" width="5" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(12)"><path d="M2.5 0v3.6" stroke="#7dd3fc" stroke-width="1.1" stroke-linecap="round"/></pattern>',
    '</defs>',
    `<rect class="wg-frame" width="${fmt(width)}" height="${fmt(height)}" rx="6" fill="var(--wg-frame)"/>`,
    `<g clip-path="url(#route-section-plot)"><rect class="wg-plot" x="${left}" y="${scale.top}" width="${fmt(plotW)}" height="${fmt(plotH)}" fill="var(--wg-plot)"/>`
  ];
  const box = (i: number, top = scale.top, bottom = scale.bottom) => {
    const [a, b] = layout.span(i);
    return `x="${fmt(x(a))}" y="${fmt(top)}" width="${fmt(Math.max(1, x(b) - x(a)))}" height="${fmt(Math.max(0, bottom - top))}"`;
  };

  // No lift: the Windgram's stable colour, as its columns without a dome read.
  columns.forEach((column, i) => { if (column.covered && column.liftMslM === null && !column.pending) parts.push(`<rect ${box(i)} class="wg-stable" fill="var(--wg-stable)"/>`); });
  // Still loading: a shimmer each column replaces as its hour lands. No data: the Windgram's hatching.
  columns.forEach((column, i) => {
    if (column.pending) parts.push(`<rect ${box(i)} class="route-section-pending" style="animation-delay:${fmt((i % 12) * -0.09)}s"/>`);
    else if (!column.covered) parts.push(`<rect ${box(i)} fill="url(#route-section-missing)"/>`);
  });

  const ticks = elevationTickMeters(scale.floorM, scale.topM, system, plotH);
  for (const heightM of ticks) parts.push(`<line x1="${left}" x2="${fmt(right)}" y1="${fmt(y(heightM))}" y2="${fmt(y(heightM))}" class="wg-grid"/>`);
  for (const turnpoint of input.turnpoints) parts.push(`<line x1="${fmt(x(turnpoint.atM))}" x2="${fmt(x(turnpoint.atM))}" y1="${scale.top}" y2="${scale.bottom}" class="wg-hourline"/>`);
  // Airspace: hatched volumes and boundary strokes over the climb dome, under the ground (which masks what reaches into it).
  // The lowest ground the stretch flies over, each end's neighbours included: a zone under the highest crest there may
  // still sit over the valley flown.
  const under = input.groundLow ?? input.ground, known = under.filter(point => Number.isFinite(point.m));
  const lowestGround = (fromM: number, toM: number) => {
    const near = known.filter((point, i) => (known[i - 1]?.atM ?? point.atM) <= toM && (known[i + 1]?.atM ?? point.atM) >= fromM);
    return near.length ? Math.min(...near.map(point => point.m)) : NaN;
  };
  const airspace = input.airspace?.length ? routeAirspaceMarkup(scale, x, input.airspace, lowestGround, right) : null;
  // Airspace that failed to load: a strip of grey dots on the chart's paper along the foot of the plot, over the ground.
  const unknownAirspace = (input.airspaceUnknown ?? []).map(([fromM, toM]) => `<rect x="${fmt(x(fromM))}" y="${fmt(scale.bottom - UNKNOWN_BAND)}" width="${fmt(Math.max(2, x(toM) - x(fromM)))}" height="${UNKNOWN_BAND}" class="route-section-airspace-unknown" fill="url(#route-section-airspace-unknown)"/>`).join('');

  // The climb dome, in the Windgram's bands.
  const envelopes = columns.map(column => Number.isFinite(column.groundM)
    ? resolveConvectiveEnvelope(column.groundM, column.liftMslM, column.thermalTopM, column.lclM, column.wStarMps) : null);
  const xs = columns.map(column => x(column.atM)), step = xs.length > 1 ? (xs.at(-1)! - xs[0]!) / (xs.length - 1) : plotW;
  const xAt = (t: number) => t <= 0 ? xs[0]! + t * step : t >= xs.length - 1 ? xs.at(-1)! + (t - xs.length + 1) * step : xs[Math.floor(t)]! + (t - Math.floor(t)) * (xs[Math.ceil(t)]! - xs[Math.floor(t)]!);
  if (columns.length) for (const band of climbDomePaths(envelopes, xAt, scale, left, right)) parts.push(`<path d="${escape(band.path)}" class="${band.className}"/>`);

  // Translucent low-stratus band over corroborated low-cloud columns; terrain drawn later masks below ground.
  columns.forEach((column, i) => {
    if (!column.lowCloud || column.pending || !column.covered) return;
    const floorM = Number.isFinite(column.groundM) ? column.groundM : scale.floorM;
    const deckTopM = Math.min(column.liftMslM ?? floorM + 1500, floorM + 1500);
    const topY = Math.max(scale.top + SKY_STRIP, y(deckTopM));
    if (topY < scale.bottom) parts.push(`<rect ${box(i, topY, scale.bottom)} class="route-section-low-cloud"/>`);
  });

  // The top of lift: solid normally, dashed and muted across corroborated low-cloud columns.
  let tolSolid = '', tolDashed = '';
  for (let i = 1; i < columns.length; i++) {
    const a = columns[i - 1]!, b = columns[i]!;
    if (a.liftMslM === null || a.pending || b.liftMslM === null || b.pending) continue;
    const seg = `M${fmt(x(a.atM))} ${fmt(y(a.liftMslM))}L${fmt(x(b.atM))} ${fmt(y(b.liftMslM))}`;
    if (a.lowCloud || b.lowCloud) tolDashed += seg; else tolSolid += seg;
  }
  if (tolSolid) parts.push(tolPathMarkup(tolSolid, WINDGRAM_PRESENTATION.strokes.lift));
  if (tolDashed) parts.push(`<path d="${tolDashed}" fill="none" class="route-section-tol-low-cloud"/>`);

  // Rain falls from the cloud (or the sky strip) to the ground; the terrain drawn next hides what lands in it.
  columns.forEach((column, i) => {
    if ((column.precipMmHr ?? 0) < RAIN_MM_HR || column.pending) return;
    const from = column.cloudBaseM !== null ? y(column.cloudBaseM) : scale.top + SKY_STRIP;
    parts.push(`<rect ${box(i, from)} fill="url(#route-section-rain)" class="route-section-rain"/>`);
  });
  // A hazard veils its stretch of sky and bands it under the sky strip: the climb there is not flyable.
  columns.forEach((column, i) => {
    if (column.parent) {
      const top = scale.top + SKY_STRIP + HAZARD_BAND + 2;
      parts.push(`<rect ${box(i, top, top + HAZARD_BAND)} fill="url(#route-section-${column.parent.warning ? 'hazard' : 'missing'})"/>`);
    }
    if (column.hazard === 'hazard-data-missing') parts.push(`<rect ${box(i, scale.top + SKY_STRIP + 1, scale.top + SKY_STRIP + 1 + HAZARD_BAND)} fill="url(#route-section-missing)"/>`);
    if (!isHazard(column)) return;
    parts.push(`<rect ${box(i)} class="route-section-veil"/><rect ${box(i, scale.top + SKY_STRIP + 1, scale.top + SKY_STRIP + 1 + HAZARD_BAND)} fill="url(#route-section-hazard)"/>`);
  });
  if (input.sunsetAtM != null && input.sunsetAtM >= 0 && input.sunsetAtM <= lengthM) {
    // After sunset the sky darkens: the line marks it, the veil covers the rest of the flight.
    const at = x(input.sunsetAtM);
    parts.push(`<rect x="${fmt(at)}" y="${scale.top}" width="${fmt(Math.max(0, right - at))}" height="${fmt(plotH)}" class="route-section-night"/>`
      + `<line x1="${fmt(at)}" x2="${fmt(at)}" y1="${scale.top}" y2="${scale.bottom}" class="route-section-sunset"/>`);
  }

  // Airspace volumes and their boundary strokes sit over the climb dome and under the ground, so terrain masks below-ground geometry.
  if (airspace) parts.push(airspace.shade, '<g class="wg-as" data-cursor-box="" visibility="hidden" aria-hidden="true"><rect class="wg-as-box"/></g>', airspace.line);
  // The ground, solid, over everything that belongs to the sky: nothing reads below it.
  let terrain = '';
  input.ground.forEach(({ atM, m }, i) => {
    if (!Number.isFinite(m)) return;
    const at = fmt(x(atM));
    terrain ||= `M${at} ${scale.bottom}`;
    terrain += `L${at} ${fmt(y(m))}`;
    if (!Number.isFinite(input.ground[i + 1]?.m)) {
      parts.push(`<path d="${terrain}L${at} ${scale.bottom}Z" class="route-section-ground"/>`);
      terrain = '';
    }
  });
  if (unknownAirspace) parts.push(unknownAirspace);

  for (const span of skyCover(input, layout)) parts.push(skyCoverSpanSvg(span, scale));

  // Cumulus and overdevelopment on their base, thinned to glyph spacing.
  let lastCloud = -Infinity;
  columns.forEach(column => {
    const at = Math.min(right - 12, Math.max(left + 12, x(column.atM)));
    if (column.cloudBaseM === null || column.pending || at - lastCloud < CLOUD_SPACING) return;
    lastCloud = at;
    parts.push(cloudGlyph(at, y(column.cloudBaseM), CLOUD_SCALE, column.overdeveloped,
      `Cloud base ${formatQuantity(column.cloudBaseM, 'elevation', undefined, system)} MSL`));
  });

  if (input.winds?.length) parts.push(...windRows(input.winds, layout, input.southern));
  else {
    // Until the winds by height arrive: boundary-layer wind, one barb per column at barb spacing, halfway up the lift.
    let lastBarb = -Infinity;
    columns.forEach(column => {
      const at = Math.min(right - BARB_INSET, Math.max(left + BARB_INSET, x(column.atM)));
      if (column.windMps === null || column.windFromDeg === null || column.pending || at - lastBarb < BARB_SPACING || !column.covered || !reached(input, column.atM)) return;
      lastBarb = at;
      const floor = Number.isFinite(column.groundM) ? column.groundM : scale.floorM, top = column.liftMslM ?? floor + 600;
      const speedKt = mpsToKnots(column.windMps), geometry = barbGeometry(speedKt, column.windFromDeg, BARB_STAFF, input.southern);
      parts.push(`<g transform="translate(${fmt(at)} ${fmt(Math.min(y(floor) - 10, y((floor + Math.max(floor, top)) / 2)))})" class="wg-barb-native ${windBarbTierClass(speedKt)}">${barbShapeMarkup(geometry)}</g>`);
    });
  }

  parts.push('</g>');
  // The crux, as the route's head reads it: a mark from the ground to the ceiling line over it, with the room between.
  if (input.crux) {
    const { atM, groundM, clearanceM } = input.crux, shown = shownClearanceM(clearanceM, system), label = formatQuantity(shown, 'elevation', undefined, system).replace('-', '−');
    const at = x(atM), y0 = y(groundM), y1 = y(groundM + clearanceM), wide = cruxWidth(label);
    if (shown < 0) {
      // The ground stands above the ceiling: a mark on the crest, its drop to the ceiling, and the deficit in the nearest sky clear of the ground, under the sky strip and hazard band.
      const pillY = Math.max(scale.top + SKY_STRIP + 1 + HAZARD_BAND + 8.5, y0 - 16);
      const inSky = (from: number) => {
        if (from < left + 2 || from + wide > right - 2) return false;
        for (let px = from - 2; px <= from + wide + 2; px += 2) if (y(layout.groundAt((px - left) / plotW * lengthM)) < pillY + 8.5) return false;
        return true;
      };
      let pill = '';
      search: for (let d = 6; d <= 48; d += 2) for (const from of [at + d, at - d - wide]) if (inSky(from)) { pill = cruxLabel(from, pillY, label); break search; }
      parts.push(`<g class="route-section-crux" data-below=""><path d="M${fmt(at - 4)} ${fmt(y0 - 8)}H${fmt(at + 4)}L${fmt(at)} ${fmt(y0 - 1)}ZM${fmt(at)} ${fmt(y0)}V${fmt(Math.min(scale.bottom, y1))}"/>${pill}</g>`);
    } else if (y0 - y1 >= 12) {
      parts.push(`<g class="route-section-crux"><path d="M${fmt(at)} ${fmt(y0 - 1)}V${fmt(y1 + 1)}M${fmt(at - 3)} ${fmt(y1 + 4)}L${fmt(at)} ${fmt(y1 + 1)}L${fmt(at + 3)} ${fmt(y1 + 4)}M${fmt(at - 3)} ${fmt(y0 - 4)}L${fmt(at)} ${fmt(y0 - 1)}L${fmt(at + 3)} ${fmt(y0 - 4)}"/>`
        + cruxLabel(at + 6 + wide > right ? at - 6 - wide : at + 6, (y0 + y1) / 2, label) + '</g>');
    }
  }

  // Heights left, as the compact Windgram labels them.
  for (const heightM of ticks) {
    const at = y(heightM);
    if (at < scale.top + 12 || at > scale.bottom - 4) continue;
    const label = roundedElevationLabel(heightM, system);
    parts.push(`<path d="M${left - 5} ${fmt(at)}h5" class="wg-tick" stroke="#fff" stroke-width="1"/>`, text(left - 8, at + 4, label, `text-anchor="end" class="wg-axis-feet"${Number(label.replace(/[^\d.-]/g, '')) % 1000 === 0 ? ' data-major=""' : ''}`));
  }
  // The Windgram's header and footer rows: time and Lift w* above, distance and ground temperature below.
  const headerX = left - 8;
  parts.push(heightAxisHeader(headerX, system), text(headerX, scale.bottom + 14, unit, 'text-anchor="end" class="wg-axis-unit"'),
    text(headerX, scale.bottom + 28, `Gnd ${unitLabel('temperature', system)}`, 'text-anchor="end" class="wg-axis-unit"'));
  for (const slot of labelSlots(input, layout)) {
    const column = slot.column, lift = column?.pending ? '…' : column?.wStarMps == null ? '—' : compactLift(convertQuantity(column.wStarMps, 'lift', system)!, system);
    const temp = column?.pending ? '…' : column?.surfaceTempC == null ? '—' : `${Math.round(convertQuantity(column.surfaceTempC, 'temperature', system)!)}°`;
    const chip = chips ? liftChipMarkup(slot.x, 31, updraftClimbBand(column?.wStarMps ?? null), lift) : null;
    parts.push(text(slot.x, 15, slot.time, 'text-anchor="middle" class="wg-hour wg-hour-top"'), chip?.markup ?? '', text(slot.x, 31, lift, `text-anchor="middle" class="wg-lift"${chip ? ` data-ink="${chip.ink}"` : ''}`),
      text(slot.x, scale.bottom + 28, temp, 'text-anchor="middle" class="wg-surface-temp"'));
  }
  const total = lengthM / unitM;
  const stepKm = [1, 2, 5, 10, 20, 50, 100].find(candidate => total / candidate <= Math.max(1, Math.floor(plotW / 60))) ?? 100;
  for (let d = stepKm; d < total - stepKm * 0.4; d += stepKm) {
    parts.push(`<line x1="${fmt(x(d * unitM))}" x2="${fmt(x(d * unitM))}" y1="${scale.bottom}" y2="${scale.bottom + 4}" stroke="#fff"/>`, text(x(d * unitM), scale.bottom + 14, `${d}`, 'text-anchor="middle" class="wg-hour"'));
  }
  // Turnpoints as the map marks them, on the plot's top edge: start ▶, numbers between, goal chequered.
  input.turnpoints.forEach((turnpoint, i) => {
    const at = x(turnpoint.atM), last = input.turnpoints.length - 1;
    const mark = i === 0 ? `<circle r="6.5" class="route-section-end"/><path d="M-2.4-4.3L4.6 0-2.4 4.3Z" fill="#fff" stroke="#fff" stroke-width=".8" stroke-linejoin="round"/>`
      : i === last ? `<circle r="6.5" class="route-section-end"/>${GOAL_FLAG}`
        : `<circle r="6.5" class="route-section-tp"/>${text(0, 3.2, String(i), 'text-anchor="middle" class="route-section-tp-label"')}`;
    parts.push(`<g transform="translate(${fmt(Math.min(right - 7, Math.max(left + 7, at)))} ${scale.top})">${mark}</g>`);
  });
  parts.push(`<rect x="${left}" y="${scale.top}" width="${fmt(plotW)}" height="${fmt(plotH)}" fill="none" stroke="var(--wg-edge)" stroke-width="1"/>`);
  // The Windgram's cursor: crosshair, top-of-lift ring, point and its tile.
  parts.push('<g class="wg-inspector" data-windgram-cursor="" visibility="hidden" aria-hidden="true">'
    + '<line data-cursor-vertical-halo=""/><line data-cursor-horizontal-halo=""/><line data-cursor-vertical=""/><line data-cursor-horizontal=""/>'
    + '<circle data-cursor-tol-ring="" r="6.5" visibility="hidden"/><circle data-cursor-point-halo="" r="7"/><circle data-cursor-point="" r="7"/>'
    + `<g data-cursor-readout="" data-callout-variant="tile-2x2">${tile2x2Renderer.renderSvg()}<g data-cursor-airspace=""></g></g></g>`, '</svg>');
  return parts.join('');
}
