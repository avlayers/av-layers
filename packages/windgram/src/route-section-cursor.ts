// The route section's cursor: the Windgram's crosshair and tile, stepping column to column and snapping to the
// levels a pilot reads (ground, top of lift, cloud base, condensation level, cloud top), never below the ground.

import { windFromComponents } from '@av/soaring';
import type { WindgramCloudLayerSummary, WindgramReading } from './scene-types.ts';
import { cursorParts, paintCursor, type CalloutHorizontalSide } from './windgram-callout-placement.ts';
import { tile2x2Renderer } from './windgram-callout-tile.ts';
import { estimateThermalClimbAtHeight } from './windgram-climb.ts';
import { skyCoverageCode } from './windgram-clouds.ts';
import { celsiusToFahrenheit, formatQuantity, mpsToKnots } from './windgram-format.ts';
import { TOL_SNAP_PX } from './windgram-hit-test.ts';
import type { RouteSectionColumn, RouteSectionInput, RouteSectionLayout, RouteSectionWind } from './route-section.ts';

/** A level the cursor snaps to. */
type RouteSnap = 'ground' | 'tol' | 'base' | 'lcl' | 'top';

/** Where the cursor sits: a column, a height (m MSL) and the level it snapped to. */
interface RoutePick {
  readonly index: number;
  readonly atM: number;
  readonly heightM: number;
  readonly snap: RouteSnap | null;
}

export interface RouteCursor {
  /** The pick under chart point (`x`, `y`), or null on an empty route. */
  pick(x: number, y: number): RoutePick | null;
  /** The pick one column across or one level up or down from `from`. */
  step(from: RoutePick, key: 'left' | 'right' | 'up' | 'down'): RoutePick;
  /** `from` carried onto this chart: the column nearest its distance, at the same level. */
  near(from: Pick<RoutePick, 'atM' | 'heightM' | 'snap'>): RoutePick | null;
  paint(pick: RoutePick, touch: boolean): void;
  hide(): void;
  /** One line for screen readers: time, height and the climb there. */
  describe(pick: RoutePick): string;
}

/** Labels for the snapped levels, in the tile's header. */
const SNAP_LABEL: Record<Exclude<RouteSnap, 'tol'>, string> = { ground: 'Ground', base: 'Cu base', lcl: 'Cond. level', top: 'Cloud top' };
/** Dry and cloud (saturated) lapse rates, and the mixed layer's dew-point fall with height, °C per m. */
const DRY_LAPSE = 0.0098, MOIST_LAPSE = 0.006, DEW_LAPSE = 0.0018;
const ROUND_M = 2;

/** The levels of one column, lowest first, inside the chart and at or above its ground. */
function levels(column: RouteSectionColumn, layout: RouteSectionLayout): { snap: RouteSnap; m: number }[] {
  const ground = Number.isFinite(column.groundM) ? column.groundM : layout.scale.floorM, out: { snap: RouteSnap; m: number }[] = [{ snap: 'ground', m: ground }];
  if (column.pending || !column.covered) return out;
  const add = (snap: RouteSnap, m: number | null) => { if (m !== null && m > ground + 20 && m <= layout.scale.topM) out.push({ snap, m }); };
  add('tol', column.liftMslM);
  if (column.cloudBaseM !== null) {
    // Lift capped at the base reads as the top of lift.
    if (column.liftMslM === null || Math.abs(column.cloudBaseM - column.liftMslM) > 30) add('base', column.cloudBaseM);
    if (column.thermalTopM !== null && column.thermalTopM > column.cloudBaseM + 100) add('top', column.thermalTopM);
  } else add('lcl', column.lclM);
  return out.sort((a, b) => a.m - b.m);
}

/** Wind at `heightM` over `atM`: the nearest wind profile, interpolated by height; the boundary-layer wind before it arrives. */
function windAt(winds: readonly RouteSectionWind[] | undefined, column: RouteSectionColumn, heightM: number): { speedKt: number | null; directionDeg: number | null } {
  if (winds?.length) {
    const atM = winds.reduce((best, wind) => Math.abs(wind.atM - column.atM) < Math.abs(best - column.atM) ? wind.atM : best, winds[0]!.atM);
    const profile = winds.filter(wind => wind.atM === atM).sort((a, b) => a.heightM - b.heightM);
    const upper = profile.findIndex(wind => wind.heightM >= heightM);
    const a = profile[Math.max(0, upper < 0 ? profile.length - 1 : upper - 1)]!, b = profile[upper < 0 ? profile.length - 1 : upper]!;
    const t = b.heightM === a.heightM ? 0 : Math.min(1, Math.max(0, (heightM - a.heightM) / (b.heightM - a.heightM)));
    // Interpolate the vector, so a veer reads through its turn.
    const vector = (w: RouteSectionWind) => [-w.mps * Math.sin(w.fromDeg * Math.PI / 180), -w.mps * Math.cos(w.fromDeg * Math.PI / 180)] as const;
    const [ua, va] = vector(a), [ub, vb] = vector(b), wind = windFromComponents(ua + (ub - ua) * t, va + (vb - va) * t);
    return { speedKt: mpsToKnots(wind.speedMps!), directionDeg: wind.directionDeg };
  }
  return { speedKt: column.windMps === null ? null : mpsToKnots(column.windMps), directionDeg: column.windFromDeg };
}

/** The Windgram's reading at one point of the route, from what the route reads; the rest stays empty. */
function routeReading(column: RouteSectionColumn, heightM: number, winds: readonly RouteSectionWind[] | undefined, index: number): WindgramReading {
  const ground = Number.isFinite(column.groundM) ? column.groundM : null, agl = ground === null ? null : Math.max(0, heightM - ground);
  // On the ground there is no climb to read; the climb cell then shows the column's peak.
  const climb = agl !== null && agl < 1 ? { estimatedClimbMps: null, peakClimbMps: estimateThermalClimbAtHeight(heightM, ground, column.liftMslM, column.thermalTopM, column.lclM, column.wStarMps).peakClimbMps }
    : estimateThermalClimbAtHeight(heightM, ground, column.liftMslM, column.thermalTopM, column.lclM, column.wStarMps);
  // In the mixed layer the air follows the dry adiabat and keeps its moisture; in the cumulus above its base it is
  // saturated and cools more slowly; above the thermal top the route reads nothing.
  const mixedTop = column.thermalTopM ?? column.liftMslM;
  const mixed = agl !== null && (agl < 1 || (mixedTop !== null && heightM <= mixedTop));
  const base = column.cloudBaseM !== null && ground !== null && column.cloudBaseM > ground ? column.cloudBaseM : null;
  let tempC: number | null = null, dewC: number | null = null;
  if (mixed && column.surfaceTempC != null) {
    if (base !== null && heightM > base) {
      tempC = column.surfaceTempC - DRY_LAPSE * (base - ground!) - MOIST_LAPSE * (heightM - base);
      dewC = tempC;
    } else {
      tempC = column.surfaceTempC - DRY_LAPSE * agl!;
      dewC = column.dewPointC == null ? null : Math.min(tempC, column.dewPointC - DEW_LAPSE * agl!);
    }
  }
  const wind = windAt(winds, column, heightM);
  const cover = column.cloudCoverPercent;
  const cu: WindgramCloudLayerSummary | null = column.cloudBaseM === null ? null : {
    kind: column.overdeveloped ? 'overdeveloped' : 'cumulus', altitudeBand: 'low', baseM: column.cloudBaseM,
    topM: Math.max(column.cloudBaseM, column.thermalTopM ?? column.cloudBaseM), depthM: Math.max(0, (column.thermalTopM ?? column.cloudBaseM) - column.cloudBaseM),
    coverageCode: skyCoverageCode(cover ?? 40), coverPercent: cover ?? 40, maxRhPercent: null, saturated: true
  };
  const inCloud = cu !== null && heightM >= cu.baseM && heightM <= cu.topM;
  return {
    hourIndex: index, validAt: '', heightM, heightAglM: agl, heightAglReference: ground === null ? null : 'terrain',
    temperatureF: tempC === null ? null : celsiusToFahrenheit(tempC), speedKt: wind.speedKt, directionDeg: wind.directionDeg, gustKt: null,
    cloud: inCloud ? 'potential' : null, dewPointC: dewC, relativeHumidityPercent: null, verticalVelocityPaS: null, windSource: null, windShear: null,
    verticalVelocitySource: null, verticalVelocityUnavailableReason: null, surfaceWindSpeedMps: null, surfaceWindDirectionDeg: null,
    precipitationMmHr: column.precipMmHr, capeJkg: null, cloudCoverTotalPercent: cover, cloudCoverLowPercent: column.lowCloudPercent,
    estimatedClimbMps: climb.estimatedClimbMps, peakClimbMps: climb.peakClimbMps,
    cloudLayers: cu ? [cu] : [], activeCloudLayer: inCloud ? cu : null,
    nearestCloudBaseAboveM: cu && heightM < cu.baseM ? cu.baseM : null, nearestCloudTopBelowM: cu && heightM > cu.topM ? cu.topM : null,
    cloudBaseM: column.cloudBaseM, effectiveCloudLimitM: column.cloudBaseM, overdeveloped: column.overdeveloped,
    cloudCapped: column.cloudBaseM !== null && column.liftMslM !== null && column.liftMslM >= column.cloudBaseM - 2,
    modelTerrainM: ground, nativeThermalTopM: column.thermalTopM, modelPblTopM: null, publishedLayerWind: null
  };
}

export function createRouteCursor(svg: SVGSVGElement | null, input: RouteSectionInput, layout: RouteSectionLayout): RouteCursor {
  const { columns, system } = input, { x, y, scale } = layout;
  const parts = cursorParts(svg), tile = tile2x2Renderer.bind(svg);
  const ceilingSamples = columns.map(column => ({ x: x(column.atM), ceilingY: column.liftMslM === null ? null : y(column.liftMslM) }));
  let side: CalloutHorizontalSide = 'right';

  const groundOf = (column: RouteSectionColumn) => Number.isFinite(column.groundM) ? column.groundM : scale.floorM;
  const at = (index: number, heightM: number, snap: RouteSnap | null): RoutePick => {
    const column = columns[index]!, ground = groundOf(column);
    const level = snap ? levels(column, layout).find(item => item.snap === snap) : undefined;
    const m = level ? level.m : Math.min(scale.topM, Math.max(ground, Math.round(heightM / ROUND_M) * ROUND_M));
    return { index, atM: column.atM, heightM: m, snap: level ? level.snap : m <= ground ? 'ground' : null };
  };
  const nearestIndex = (atM: number) => columns.reduce((best, column, i) => Math.abs(column.atM - atM) < Math.abs(columns[best]!.atM - atM) ? i : best, 0);

  const pick = (px: number, py: number): RoutePick | null => {
    if (!columns.length) return null;
    const index = nearestIndex((Math.min(layout.right, Math.max(layout.left, px)) - layout.left) / Math.max(1, layout.right - layout.left) * input.lengthM);
    const column = columns[index]!, heightM = layout.heightAt(py);
    // Magnetic, as the Windgram's cursor: the nearest level within the snap distance wins; below the ground is the ground.
    let best: { snap: RouteSnap; m: number } | null = null, bestPx = TOL_SNAP_PX;
    for (const level of levels(column, layout)) {
      const distance = Math.abs(y(level.m) - py) - (level.snap === 'tol' ? 2 : 0);
      if (distance <= bestPx) { best = level; bestPx = distance; }
    }
    return best ? at(index, best.m, best.snap) : at(index, heightM, null);
  };

  const step = (from: RoutePick, key: 'left' | 'right' | 'up' | 'down'): RoutePick => {
    if (key === 'left' || key === 'right') {
      const index = Math.min(columns.length - 1, Math.max(0, from.index + (key === 'left' ? -1 : 1)));
      const kept = at(index, from.heightM, from.snap);
      return from.snap && kept.snap !== from.snap ? at(index, from.heightM, null) : kept;
    }
    const column = columns[from.index]!, list = levels(column, layout);
    const next = key === 'up' ? list.find(level => level.m > from.heightM + 1) : list.findLast(level => level.m < from.heightM - 1);
    if (next) return at(from.index, next.m, next.snap);
    return at(from.index, key === 'up' ? scale.topM : groundOf(column), key === 'up' ? null : 'ground');
  };

  const near = (from: Pick<RoutePick, 'atM' | 'heightM' | 'snap'>): RoutePick | null => {
    if (!columns.length) return null;
    const index = nearestIndex(from.atM), kept = at(index, from.heightM, from.snap);
    return from.snap && kept.snap !== from.snap ? at(index, from.heightM, null) : kept;
  };

  const header = (p: RoutePick) => {
    const column = columns[p.index]!, agl = p.heightM - groundOf(column);
    const height = `${formatQuantity(Math.max(0, agl), 'elevation', undefined, system)} AGL`;
    return p.snap === 'ground' ? SNAP_LABEL.ground : p.snap && p.snap !== 'tol' ? `${SNAP_LABEL[p.snap]} ${height}` : height;
  };

  const paint = (p: RoutePick, touch: boolean) => {
    const column = columns[p.index];
    if (!column || !svg) return;
    const time = column.time ?? '';
    side = paintCursor(parts, {
      x: x(column.atM), y: y(p.heightM), top: scale.top, bottom: scale.bottom, left: layout.left, right: layout.right,
      tolY: p.snap !== 'tol' && column.liftMslM !== null && !column.pending ? y(column.liftMslM) : null,
      paintCallout: () => tile.paint({
        aglText: header(p), mslText: `${formatQuantity(p.heightM, 'elevation', undefined, system)} MSL`, useTol: p.snap === 'tol',
        telemetry: { timeChip: time, compactTime: time, altChip: '', snappedToTol: p.snap === 'tol', canSnapToTol: column.liftMslM !== null, calloutBadge: '', calloutMeteo: '', calloutSoar: '', hasPositiveClimb: false },
        reading: routeReading(column, p.heightM, input.winds, p.index), unitSystem: system
      }),
      bounds: { left: 0, top: 0, right: input.width, bottom: input.height }, ceilingSamples, preferredSide: side, touchMode: touch
    });
  };

  const hide = () => { parts.group?.setAttribute('visibility', 'hidden'); parts.tolRing?.setAttribute('visibility', 'hidden'); };

  const describe = (p: RoutePick) => {
    const column = columns[p.index]!, reading = routeReading(column, p.heightM, input.winds, p.index);
    const climb = reading.estimatedClimbMps;
    return [column.time, p.snap === 'tol' ? `Top of lift ${header(p)}` : header(p), `${formatQuantity(p.heightM, 'elevation', undefined, system)} MSL`,
      climb ? `Climb ${formatQuantity(climb, 'lift', 1, system)}` : null].filter(Boolean).join(', ');
  };

  return { pick, step, near, paint, hide, describe };
}
