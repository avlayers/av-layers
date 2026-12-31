// The Sounding: a skew-T of one hour at the point, on axes fixed for its day so stepping hours shows the air change.
// Height runs up the page; isotherms lean 45°, so a dry-adiabatic layer stands upright.

import { SURFACE_WIND_AGL_M } from '@av/soaring/parameters';
import { baseUnitSystem, formatNumber } from '@av/client';
import { KNOTS_PER_MPS } from '@av/contracts/units';
import { PRECIP_DRY_LIGHTNING } from '@av/contracts/wind-data';
import { windFromComponents } from '@av/soaring';
import type { PublishedForecastHour } from './internal-meteo.ts';
import { DRY_LAPSE, parcelLclM, parcelTrace, STEP_M, saturatedLapseKPerM, soundingColumn, triggerTemperatureC, type SoundingColumn } from './sounding-physics.ts';
import { barbGeometry } from './wind-barb.ts';
import { keyChip, keyGroup, windTierChips, windTitle, type KeyChart } from './key-markup.ts';
import { effectiveHourUsableLiftTopM, isHourNativeLiftFallback } from './windgram-climb.ts';
import { classifyConvectiveCloudRegime, convectiveCloudBaseM, HIGH_INSTABILITY_CAPE_JKG, hourPilotCeiling } from './windgram-clouds.ts';
import { compass16, convertQuantity, elevationTickMeters, formatQuantity, roundedElevationLabel, svgNumber as fmt, unitLabel, type DisplayUnits } from './windgram-format.ts';
import { barbShapeMarkup, boltPath, CLOUD_PATH } from './windgram-glyphs.ts';
import { escapeMarkup as escape, svgText as text, tolPathMarkup } from './windgram-markup.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { windBarbTierClass } from './windgram-wind-tiers.ts';
import './styles/windgram-chart.css';
import './styles/windgram-sounding.css';

interface SoundingInput {
  /** The shown day's hours: they fix the axes. */
  readonly hours: readonly PublishedForecastHour[];
  /** The drawn hour, an index into `hours`. */
  readonly index: number;
  readonly width: number;
  readonly height: number;
  readonly system: DisplayUnits;
  readonly southern: boolean;
  readonly theme: WindgramTheme;
  /** Sun up, ms; the trigger temperature shows only by day. */
  readonly daylight: { readonly sunrise: number; readonly sunset: number } | null;
  /** The hour, e.g. `Sat 14:00`. */
  readonly label: string;
  /** Multiplies source CAPE before comparing against `HIGH_INSTABILITY_CAPE_JKG` (1.5 for mixed-layer CAPE, 1 otherwise). */
  readonly capeFactor?: number;
  /** Prefixes the SVG's `<clipPath>` id, unique per document. */
  readonly idPrefix?: string;
}

/** Values at one height: the height and wind as text, air and dew point as text for their own colours. */
export interface SoundingReading { readonly height: string; readonly air: string; readonly dew: string | null; readonly wind: string | null }

interface Sounding {
  readonly svg: string;
  /** The values at a height under the pointer (px from the top of the SVG), or null off the drawn air. */
  readAt(y: number): SoundingReading | null;
  /** Where the readout rests (px from the top): the top of lift, when drawn. */
  readonly restY: number | null;
}

/** Isotherm lean, °C per km: isotherms run at 45°, so the 9.8 °C/km dry adiabat stands near upright. */
const SKEW_C_PER_KM = 10;
/** The window: at least this far above the floor, and this far above the highest top of lift. */
const MIN_DEPTH_M = 3000, ABOVE_TOL_M = 1500;
/** The 500 hPa standard-atmosphere height, m: the window stops there unless a top of lift comes within `ABOVE_CAPPED_TOL_M` of it. */
const TOP_CAP_M = 5574, ABOVE_CAPPED_TOL_M = 1000;
/** Narrower windows (a floor near the profile top) draw an empty plot. */
const MIN_WINDOW_M = 500;
const MARGIN = { left: 40, right: 30, top: 8, bottom: 18 } as const;
const BARB_SPACING_PX = 20, STAFF = 18, PAD_C = 2;

interface Hour {
  readonly hour: PublishedForecastHour;
  readonly column: SoundingColumn;
  readonly tolM: number | null;
  readonly fallback: boolean;
  readonly baseM: number | null;
  /** Cumulus with storm-grade CAPE, as the Windgram's hazard reads it. */
  readonly stormy: boolean;
  /** Parcel trace from the floor, when the hour has lift to draw. */
  readonly trace: readonly { z: number; t: number }[];
  readonly triggerC: number | null;
}

export function renderSounding(input: SoundingInput): Sounding {
  const { width, height, system } = input;
  const columns = input.hours.map(hour => ({ hour, column: soundingColumn(hour) }));
  const drawable = columns.filter((c): c is { hour: PublishedForecastHour; column: SoundingColumn } => c.column !== null);
  const selected = columns[input.index]?.column ?? null;
  // The map's bolt at the point (`storm-level` 1, 2 or 3), as the Windgram draws it.
  const storm = (input.hours[input.index]?.stormLevel ?? 0) >= PRECIP_DRY_LIGHTNING;
  const valleyCeiling = selected?.belowGroundBridgeExceeded ?? false;
  const frame = (body: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" class="windgram wg-sounding" data-wg-theme="${input.theme}" role="img" aria-label="${escape(`Sounding, ${input.label}${storm ? ', storm' : ''}${valleyCeiling ? ', valley ceiling' : ''}`)}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><rect class="wg-sounding-frame" width="${width}" height="${height}" rx="6"/>${body}</svg>`;
  const empty = { svg: frame(`<rect class="wg-sounding-plot" x="${MARGIN.left}" y="${MARGIN.top}" width="${Math.max(0, width - MARGIN.left - MARGIN.right)}" height="${Math.max(0, height - MARGIN.top - MARGIN.bottom)}"/>`), readAt: () => null, restY: null };
  if (!drawable.length || !selected) return empty;

  const floorM = Math.min(...drawable.map(c => c.column.floorM));
  const highestTolM = Math.max(...drawable.map(c => effectiveHourUsableLiftTopM(c.hour, hourPilotCeiling(c.hour)?.m ?? null) ?? -Infinity));
  const wantedM = Math.max(floorM + MIN_DEPTH_M, highestTolM + ABOVE_TOL_M);
  const topM = Math.min(wantedM, Math.max(TOP_CAP_M, highestTolM + ABOVE_CAPPED_TOL_M, floorM + MIN_DEPTH_M), ...drawable.map(c => c.column.topM));
  if (!(topM - floorM >= MIN_WINDOW_M)) return empty;
  // The trigger temperature reads the morning: hours up to the day's warmest.
  const warmestMs = Date.parse(drawable.reduce((a, b) => (b.hour.surface.temperatureC ?? -Infinity) > (a.hour.surface.temperatureC ?? -Infinity) ? b : a).hour.validAt);
  const capeFactor = input.capeFactor ?? 1;
  const hours: Hour[] = drawable.map(({ hour, column }) => {
    const tolM = effectiveHourUsableLiftTopM(hour, hourPilotCeiling(hour)?.m ?? null), fallback = isHourNativeLiftFallback(hour);
    const regime = classifyConvectiveCloudRegime(hour), baseM = convectiveCloudBaseM(hour, regime);
    const lift = (hour.thermalVelocityMps ?? 0) > 0 && !fallback;
    const ms = Date.parse(hour.validAt);
    const day = input.daylight !== null && ms >= input.daylight.sunrise && ms <= Math.min(input.daylight.sunset, warmestMs);
    const triggerC = regime === 'none' && day ? triggerTemperatureC(column, topM) : null;
    return {
      hour, column, tolM, fallback, baseM, stormy: regime !== 'none' && (hour.surface.capeJkg ?? 0) * capeFactor >= HIGH_INSTABILITY_CAPE_JKG,
      // Saturated from the drawn cloud base, so the bend meets the cloud mark; a blue hour's parcel saturates at its own LCL.
      trace: lift ? parcelTrace(column, baseM ?? parcelLclM(column), topM) : [],
      triggerC: triggerC !== null && column.parcel && triggerC > column.parcel.t ? triggerC : null,
    };
  });
  const shown = hours.find(h => h.column === selected);

  // Scales: height up the plot; temperature across it leaning `SKEW_C_PER_KM`, at 45° when the day's values fit.
  const left = MARGIN.left, right = width - MARGIN.right, top = MARGIN.top, bottom = height - MARGIN.bottom;
  const plotW = Math.max(1, right - left), plotH = Math.max(1, bottom - top);
  const pxPerM = plotH / (topM - floorM);
  const skewed = (t: number, z: number) => t + SKEW_C_PER_KM * (z - floorM) / 1000;
  // The window fits the day's air, parcel and trigger, and its dew points when there is room; it centres a narrower day.
  let warmest = -Infinity, coldest = Infinity;
  for (const h of hours) {
    for (let z = h.column.floorM; z <= topM; z += 100) {
      const air = skewed(h.column.air(z), z);
      if (Number.isFinite(air)) { warmest = Math.max(warmest, air); coldest = Math.min(coldest, air); }
    }
    for (const l of h.hour.levels) {
      if (l.heightM !== null && l.dewPointC !== null && l.heightM >= h.column.floorM && l.heightM <= topM) coldest = Math.min(coldest, skewed(l.dewPointC, l.heightM));
    }
    if (h.hour.surface.dewPointC !== null && h.column.modelGroundM >= h.column.floorM) coldest = Math.min(coldest, skewed(h.hour.surface.dewPointC, h.column.modelGroundM));
    for (const p of h.trace) warmest = Math.max(warmest, skewed(p.t, p.z));
    if (h.triggerC !== null) warmest = Math.max(warmest, h.triggerC);
  }
  // A tall plot steepens the isotherms rather than cut the day's dew points off.
  const pxPerC = Math.min(pxPerM * 1000 / SKEW_C_PER_KM, plotW / Math.max(1, warmest - coldest + 2 * PAD_C));
  const spanC = plotW / pxPerC;
  const rightC = Math.max(warmest + PAD_C, (warmest + coldest) / 2 + spanC / 2);
  const y = (z: number) => bottom - (z - floorM) * pxPerM;
  const x = (t: number, z: number) => right - (rightC - skewed(t, z)) * pxPerC;
  const pt = (t: number, z: number) => `${fmt(x(t, z))} ${fmt(y(z))}`;
  const line = (points: readonly { z: number; t: number }[]) => {
    let d = '', pen = false;
    for (const p of points) {
      if (!Number.isFinite(p.t) || !Number.isFinite(p.z)) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${pt(p.t, p.z)}`; pen = true;
    }
    return d;
  };
  const clipId = `${input.idPrefix ?? 'wg'}-sounding-clip`;
  const parts: string[] = [`<defs><clipPath id="${clipId}"><rect x="${left}" y="${top}" width="${plotW}" height="${plotH}"/></clipPath></defs>`,
    `<rect class="wg-sounding-plot" x="${left}" y="${top}" width="${plotW}" height="${plotH}"/>`, `<g clip-path="url(#${clipId})">`];

  // Background: altitude grid, isotherms on round display values, dry adiabats every 10 °C, three saturated adiabats.
  const ticks = elevationTickMeters(floorM, topM, system, plotH);
  for (const m of ticks) parts.push(`<path class="wg-grid" d="M${left} ${fmt(y(m))}H${right}"/>`);
  const leftC = rightC - spanC - SKEW_C_PER_KM * (topM - floorM) / 1000;
  const imperial = baseUnitSystem(system) === 'imperial';
  const [scale, offset] = imperial ? [1.8, 32] : [1, 0], step = imperial ? 20 : 10;
  const isotherms: { c: number; label: number }[] = [];
  for (let v = Math.ceil((leftC * scale + offset) / step) * step; (v - offset) / scale <= rightC; v += step) isotherms.push({ c: (v - offset) / scale, label: v });
  for (const { c } of isotherms) if (Math.abs(c) > 1e-9) parts.push(`<path class="wg-sounding-isotherm" d="M${pt(c, floorM)}L${pt(c, topM)}"/>`);
  parts.push(`<path class="wg-sounding-freezing" d="M${pt(0, floorM)}L${pt(0, topM)}"/>`);
  for (let c = Math.ceil((rightC - spanC) / 10) * 10; c <= rightC; c += 10) {
    parts.push(`<path class="wg-sounding-dry" d="M${pt(c, floorM)}L${pt(c - DRY_LAPSE * (topM - floorM), topM)}"/>`);
  }
  for (const share of [0.35, 0.6, 0.85]) {
    const start = Math.round((rightC - spanC * share) / 5) * 5, path: { z: number; t: number }[] = [];
    for (let z = floorM, t = start; z <= topM; z += 100) { path.push({ z, t }); t -= saturatedLapseKPerM(t, selected.pressure(z)) * 100; }
    parts.push(`<path class="wg-sounding-moist" d="${line(path)}"/>`);
  }

  // The thermal layer (parcel warmer than the air, up to the top of lift) and, on overdeveloped hours, storm CAPE.
  const shade = (from: number, to: number, className: string) => {
    if (!shown) return;
    let run: { z: number; t: number; air: number }[] = [];
    const flush = () => {
      if (run.length > 1) parts.push(`<path class="${className}" d="M${run.map(p => pt(p.t, p.z)).join('L')}L${[...run].reverse().map(p => pt(p.air, p.z)).join('L')}Z"/>`);
      run = [];
    };
    for (const p of shown.trace) {
      const air = shown.column.air(p.z);
      if (p.z >= from && p.z <= to && p.t > air) run.push({ ...p, air }); else flush();
    }
    flush();
  };
  if (shown?.tolM != null && !shown.fallback) shade(shown.column.floorM, shown.tolM, 'wg-sounding-thermal');
  if (shown?.stormy && shown.baseM !== null) shade(shown.baseM, topM, 'wg-sounding-storm');

  // Ground, air (dotted below model ground), dew point, parcel.
  const col = selected;
  parts.push(`<rect class="wg-sounding-ground" x="${left}" y="${fmt(y(col.floorM))}" width="${plotW}" height="${fmt(Math.max(0, bottom - y(col.floorM)))}"/>`);
  const dew = (pick: (l: PublishedForecastHour['levels'][number]) => number | null, surface: number | null) => {
    const points = [
      ...(surface !== null ? [{ z: col.modelGroundM, t: surface }] : []),
      ...shown!.hour.levels.filter(l => l.heightM !== null && l.heightM > col.modelGroundM).map(l => ({ z: l.heightM!, t: pick(l) ?? NaN })),
    ].filter(p => p.z <= topM + 1);
    if (col.floorM <= col.modelGroundM) return points;
    const i = points.findIndex(p => p.z >= col.floorM);
    if (i <= 0) return points.slice(Math.max(0, i));
    const a = points[i - 1]!, b = points[i]!;
    return [{ z: col.floorM, t: a.t + (col.floorM - a.z) / (b.z - a.z) * (b.t - a.t) }, ...points.slice(i)];
  };
  if (shown) {
    if (col.floorM < col.modelGroundM && col.parcel) {
      parts.push(`<path class="wg-sounding-air wg-sounding-below" d="${line([{ z: col.floorM, t: col.air(col.floorM) }, { z: col.modelGroundM, t: col.air(col.modelGroundM) }])}"/>`);
    }
    // The air as the lift model reads it: below the first level it runs at the lowest layer's lapse, so the parcel's
    // start sits its surface excess to the right.
    const from = Math.max(col.floorM, col.modelGroundM);
    const air = [{ z: from, t: col.air(from) }, ...shown.hour.levels.filter(l => l.heightM !== null && l.heightM > from && l.heightM <= topM + 1)
      .map(l => ({ z: l.heightM!, t: l.temperatureC ?? NaN }))];
    parts.push(`<path class="wg-sounding-air" d="${line(air)}"/>`);
    parts.push(`<path class="wg-sounding-dew" d="${line(dew(l => l.dewPointC, shown.hour.surface.dewPointC))}"/>`);
    // Above the top of lift the thermal line fades: no climb there.
    const cut = shown.tolM ?? Infinity;
    if (shown.trace.length) parts.push(`<path class="wg-sounding-parcel" d="${line(shown.trace.filter(p => p.z <= cut + STEP_M))}"/>`);
    if (shown.trace.length && Number.isFinite(cut)) parts.push(`<path class="wg-sounding-parcel wg-sounding-spent" d="${line(shown.trace.filter(p => p.z >= cut - STEP_M))}"/>`);
  }
  parts.push('</g>');

  // Markers: top of lift, cumulus base, trigger temperature.
  if (shown?.tolM != null && shown.tolM <= topM) {
    const d = `M${left} ${fmt(y(shown.tolM))}H${right}`, title = `Top of lift ${roundedElevationLabel(shown.tolM, system)} ${unitLabel('elevation', system)}`;
    parts.push(shown.fallback ? `<path class="wg-tol-native" d="${d}"><title>${escape(title)}</title></path>` : tolPathMarkup(d, 2.2, title));
  }
  if (shown && shown.baseM !== null && shown.baseM >= floorM && shown.baseM <= topM) {
    const at = shown.trace.find(p => p.z >= shown.baseM!);
    const cx = at ? x(at.t, at.z) : right - 24;
    parts.push(`<g class="wg-cloud-symbol" transform="translate(${fmt(cx)} ${fmt(y(shown.baseM))}) scale(0.5)"><title>${escape(`Cloud base ${roundedElevationLabel(shown.baseM, system)} ${unitLabel('elevation', system)}`)}</title><path d="${CLOUD_PATH}" class="${classifyConvectiveCloudRegime(shown.hour) === 'od' ? 'wg-cloud-od' : 'wg-cloud-cu'}"/></g>`);
  }
  if (storm) parts.push(`<path d="${boltPath(left + 8, top + 3, 12)}" class="wg-storm-bolt"><title>Storm</title></path>`);
  if (col.belowGroundBridgeExceeded) {
    parts.push(`<text x="${left + 6}" y="${fmt(bottom - 6)}" class="wg-sounding-label wg-sounding-note"><title>Ground &gt;1,000 m below model ground</title>Valley ceiling</text>`);
  }
  if (shown?.triggerC != null) {
    const tx = x(shown.triggerC, col.floorM), ty = y(col.floorM);
    parts.push(`<g class="wg-sounding-trigger"><title>Trigger temperature</title><path d="M${fmt(tx)} ${fmt(ty)}v-7"/><g transform="translate(${fmt(tx)} ${fmt(ty - 12)}) scale(0.32)"><path d="${CLOUD_PATH}" class="wg-cloud-cu"/></g>${text(tx - 4, ty - 9, `${formatNumber(Math.round(convertQuantity(shown.triggerC, 'temperature', system)!))}°`, 'text-anchor="end" class="wg-sounding-label"')}</g>`);
  }

  // Wind barbs down the right edge.
  if (shown) {
    let lastY = Infinity;
    for (const l of shown.hour.levels) {
      if (l.heightM === null || l.heightM < col.floorM || l.heightM > topM) continue;
      const wind = windFromComponents(l.uWindMps, l.vWindMps), by = y(l.heightM);
      if (wind.speedMps === null || lastY - by < BARB_SPACING_PX) continue;
      lastY = by;
      const kt = wind.speedMps * KNOTS_PER_MPS;
      parts.push(`<g transform="translate(${fmt(right + MARGIN.right / 2)} ${fmt(by)})" class="${windBarbTierClass(kt)}">${barbShapeMarkup(barbGeometry(kt, wind.directionDeg ?? 0, STAFF * 0.75, input.southern))}</g>`);
    }
  }

  // Axes: altitude on the left, temperature along the bottom.
  parts.push(text(left - 4, top + 7, `${unitLabel('elevation', system)} MSL`, 'text-anchor="end" class="wg-sounding-label wg-sounding-unit"'));
  for (const m of ticks) if (y(m) > top + 16) parts.push(text(left - 4, y(m) + 3, roundedElevationLabel(m, system), 'text-anchor="end" class="wg-sounding-label"'));
  let lastX = -Infinity;
  for (const { c, label } of isotherms) {
    const tx = x(c, floorM);
    if (tx < left + 6 || tx > right - 6 || tx - lastX < 26) continue;
    lastX = tx;
    parts.push(text(tx, height - 5, `${formatNumber(label)}°`, 'text-anchor="middle" class="wg-sounding-label"'));
  }

  const dotted = col.floorM < col.modelGroundM && col.parcel !== null;
  const nodes = (pick: (l: PublishedForecastHour['levels'][number]) => number | null, surface: number | null, surfaceM: number) => [
    ...(surface !== null ? [{ z: surfaceM, v: surface }] : []),
    ...(shown?.hour.levels ?? []).flatMap(l => l.heightM !== null && l.heightM > surfaceM && pick(l) !== null ? [{ z: l.heightM, v: pick(l)! }] : []),
  ];
  const surface = shown?.hour.surface;
  const dewNodes = nodes(l => l.dewPointC, surface?.dewPointC ?? null, col.modelGroundM);
  const uNodes = nodes(l => l.uWindMps, surface?.windU ?? null, col.modelGroundM + SURFACE_WIND_AGL_M), vNodes = nodes(l => l.vWindMps, surface?.windV ?? null, col.modelGroundM + SURFACE_WIND_AGL_M);
  const readAt = (py: number): SoundingReading | null => {
    if (!shown || py < top || py > bottom) return null;
    const z = floorM + (bottom - py) / pxPerM, t = col.air(z);
    if (z < col.floorM || (z < col.modelGroundM && !dotted) || !Number.isFinite(t)) return null;
    const td = interpolate(dewNodes, z), wind = windFromComponents(interpolate(uNodes, z), interpolate(vNodes, z));
    return {
      height: `${roundedElevationLabel(z, system)} ${unitLabel('elevation', system)}`,
      air: formatQuantity(t, 'temperature', 0, system),
      dew: td === null ? null : formatQuantity(td, 'temperature', 0, system),
      wind: wind.speedMps === null ? null : `${wind.directionDeg === null ? '' : `${compass16(wind.directionDeg)} `}${formatQuantity(wind.speedMps, 'wind', 0, system)}`,
    };
  };
  parts.push(`<path data-sounding-cursor class="wg-sounding-cursor" d="M${left} 0H${right}" visibility="hidden"/>`);
  return { svg: frame(parts.join('')), readAt, restY: shown?.tolM != null && shown.tolM <= topM ? y(shown.tolM) : null };
}

function interpolate(nodes: readonly { z: number; v: number }[], z: number): number | null {
  const i = nodes.findIndex(n => n.z >= z);
  if (i < 0) return null;
  if (i === 0) return nodes[0]!.z - z < 50 ? nodes[0]!.v : null;
  const a = nodes[i - 1]!, b = nodes[i]!;
  return a.v + (z - a.z) / (b.z - a.z) * (b.v - a.v);
}

/** The Sounding's key in the layer Key's form. */
export function soundingKeyMarkup(theme: WindgramTheme, system: DisplayUnits, southern: boolean, storms = false): string {
  const chart: KeyChart = { view: 'wg-sounding', theme };
  const chip = (swatch: string, label: string) => keyChip(chart, swatch, label);
  return [
    keyGroup('Profile', [
      chip('<path class="wg-sounding-air" d="M1 6H21"/>', 'Air'),
      chip('<path class="wg-sounding-dew" d="M1 6H21"/>', 'Dew point'),
      chip('<path class="wg-sounding-parcel" d="M1 6H21"/>', 'Thermal'),
    ]),
    keyGroup('Lift and storms', [
      chip('<rect class="wg-sounding-thermal" width="22" height="12"/>', 'Lift'),
      chip('<rect class="wg-sounding-storm" width="22" height="12"/>', 'Storm CAPE'),
      ...storms ? [chip(`<path d="${boltPath(11, 0.5, 11)}" class="wg-storm-bolt"/>`, 'Storm')] : [],
      chip(tolPathMarkup('M1 6H21', 2.2), 'Top of lift'),
      chip(`<g transform="translate(11 7) scale(0.4)"><path d="${CLOUD_PATH}" class="wg-cloud-cu"/></g>`, 'Cloud base · trigger'),
    ]),
    keyGroup(windTitle(system), windTierChips(chart, system, southern)),
  ].join('');
}
