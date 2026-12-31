// The route section's cursor: the Windgram's crosshair and tile, stepping column to column and snapping to the
// levels a pilot reads (ground, top of lift, cloud base, condensation level, cloud top), never below the ground.

import { isHazard } from '@av/client';
import { windFromComponents } from '@av/soaring';
import { cursorParts, paintCursor, type CalloutHorizontalSide } from './windgram-callout-placement.ts';
import { bindTile, type TileReading } from './route-tile.ts';
import { estimateThermalClimbAtHeight } from './windgram-climb.ts';
import { formatQuantity, mpsToKnots } from './windgram-format.ts';
import type { RouteSectionColumn, RouteSectionInput, RouteSectionLayout, RouteSectionWind } from './route-section.ts';
import { isCaution, isNoGo, UNKNOWN_TAG, zoneName } from './airspace-limit.ts';
import { airspaceRows, FL_FLOOR_NOTE, routeBoxAt, routeBoxRect, routeZonesAt } from './windgram-airspace.ts';

/** The cursor snaps to the lift top this close, px. */
const TOL_SNAP_PX = 16;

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
const ROUND_M = 2;
const NO_WIND = { speedKt: null, directionDeg: null };

export const reached = (input: RouteSectionInput, atM: number) =>
  input.unreachedAtM == null || (input.unreachedInclusive ? atM < input.unreachedAtM : atM <= input.unreachedAtM);

/** The levels of one column, lowest first, inside the chart and at or above its ground. */
function levels(column: RouteSectionColumn, layout: RouteSectionLayout): { snap: RouteSnap; m: number }[] {
  const known = Number.isFinite(column.groundM), ground = known ? column.groundM : layout.scale.floorM;
  const out: { snap: RouteSnap; m: number }[] = known ? [{ snap: 'ground', m: ground }] : [];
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

// The section pins one forecast frame per distance. Only that column can bracket the cursor.
function windAt(input: RouteSectionInput, column: RouteSectionColumn, heightM: number) {
  if (!column.covered || column.pending || !reached(input, column.atM)) return NO_WIND;
  let a: RouteSectionWind | undefined, b: RouteSectionWind | undefined;
  for (const wind of input.winds ?? []) {
    if (wind.atM !== column.atM) continue;
    if (wind.heightM <= heightM && (!a || wind.heightM > a.heightM)) a = wind;
    if (wind.heightM >= heightM && (!b || wind.heightM < b.heightM)) b = wind;
  }
  if (!a && !b) {
    // Only a column without a profile can use its boundary-layer mean.
    if (column.windMps === null || column.liftMslM === null || heightM > column.liftMslM) return NO_WIND;
    return { speedKt: mpsToKnots(column.windMps), directionDeg: column.windFromDeg };
  }
  if (!a || !b) return NO_WIND;
  const t = a === b ? 0 : (heightM - a.heightM) / (b.heightM - a.heightM);
  const vector = (w: RouteSectionWind) => [-w.mps * Math.sin(w.fromDeg * Math.PI / 180), -w.mps * Math.cos(w.fromDeg * Math.PI / 180)] as const;
  const [ua, va] = vector(a), [ub, vb] = vector(b), wind = windFromComponents(ua + (ub - ua) * t, va + (vb - va) * t);
  return { speedKt: mpsToKnots(wind.speedMps!), directionDeg: wind.directionDeg };
}

function routeClimb(column: RouteSectionColumn, heightM: number): { estimatedClimbMps: number | null; peakClimbMps: number | null } {
  if (column.pending || !column.covered) return { estimatedClimbMps: null, peakClimbMps: null };
  const ground = Number.isFinite(column.groundM) ? column.groundM : null;
  const climb = estimateThermalClimbAtHeight(heightM, ground, column.liftMslM, column.thermalTopM, column.lclM, column.wStarMps);
  // On the ground there is no climb to read. The tile then shows the column's peak.
  if (ground !== null && heightM - ground < 1) climb.estimatedClimbMps = null;
  return climb;
}

const routeReading = (column: RouteSectionColumn, heightM: number, input: RouteSectionInput): TileReading => ({
  heightM, ...windAt(input, column, heightM), ...routeClimb(column, heightM), thermalTopM: column.thermalTopM,
  cloudBaseM: column.cloudBaseM, overdeveloped: column.overdeveloped,
  cloudCapped: column.cloudBaseM !== null && column.liftMslM !== null && column.liftMslM >= column.cloudBaseM - 2,
  cloudCoverPercent: column.cloudCoverPercent, precipMmHr: column.precipMmHr,
  // A known lift top, ground and w* that give no climb; without one of them the climb is unknown.
  noLift: column.covered && !column.pending && (column.noLift || (column.wStarMps !== null && Number.isFinite(column.groundM)))
});

/** `showRows` puts the airspace rows' markup under the tile (route-section.ts owns that HTML sink). */
export function createRouteCursor(svg: SVGSVGElement | null, input: RouteSectionInput, layout: RouteSectionLayout, showRows?: (markup: string) => void): RouteCursor {
  const { system, ground } = input, { x, y, scale, groundAt } = layout;
  // The nearest crest can be known at the edge of a gap in the terrain line.
  const columns = ground.length && ground.every(point => Number.isFinite(point.m)) ? input.columns
    : input.columns.map(column => Number.isFinite(groundAt(column.atM)) ? column : { ...column, groundM: NaN });
  const parts = cursorParts(svg), paintTile = bindTile(svg);
  const box = svg?.querySelector<SVGGElement>('[data-cursor-box]') ?? null;
  // The airspace over each column's span, found once per column; its rows go under the tile.
  const zones = new Map<number, ReturnType<typeof routeZonesAt>>();
  const zonesAt = (index: number) => {
    const cached = zones.get(index);
    if (cached) return cached;
    const [from, to] = layout.span(index);
    const found = routeZonesAt(scale, input.airspace ?? [], from, to);
    // Airspace that failed to load over the column: a `?` chip (as on the point's Windgram), the words in the description.
    const label = (tag: string, nogo = false, unknown = false) => found.unshift({ tag, nogo, unknown, floor: null, ceiling: null, above: false });
    if (input.airspaceUnknown?.some(([a, b]) => a < to && from < b)) label(UNKNOWN_TAG);
    const column = columns[index];
    if (column?.lowCloud) label('Low cloud · Base ?');
    if (column?.boundaryIncomplete) label('Grid edge · < 15 km');
    const parent = column?.parent;
    if (parent) label(parent.label, parent.warning);
    // The column's own hazard leads: in the no-go colour as a parent's warning, missing data in the no-data grey.
    if (column?.hazardLabel) label(column.hazardLabel, isHazard(column), !isHazard(column));
    zones.set(index, found);
    return found;
  };
  const ceilingSamples = columns.map(column => ({ x: x(column.atM), ceilingY: column.liftMslM === null ? null : y(column.liftMslM) }));
  let side: CalloutHorizontalSide = 'right';

  const groundOf = (column: RouteSectionColumn) => Number.isFinite(column.groundM) ? column.groundM : scale.floorM;
  const at = (index: number, heightM: number, snap: RouteSnap | null): RoutePick => {
    const column = columns[index]!, ground = groundOf(column);
    const level = snap ? levels(column, layout).find(item => item.snap === snap) : undefined;
    const m = level ? level.m : Math.min(scale.topM, Math.max(ground, Math.round(heightM / ROUND_M) * ROUND_M));
    return { index, atM: column.atM, heightM: m, snap: level ? level.snap : m === column.groundM ? 'ground' : null };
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

  // A column timed `—` (no arrival to give) leads the tile and the description with nothing rather than a dash.
  const timeOf = (column: { readonly time?: string }) => column.time === '—' ? '' : column.time ?? '';
  const header = (p: RoutePick) => {
    const column = columns[p.index]!, agl = p.heightM - column.groundM;
    if (!Number.isFinite(agl)) return '';
    const height = `${formatQuantity(Math.max(0, agl), 'elevation', undefined, system)} AGL`;
    if (p.snap === 'tol' && column.cloudBaseM !== null && column.liftMslM !== null && column.cloudBaseM < column.liftMslM) return `Dry top ${height}`;
    return p.snap === 'ground' ? SNAP_LABEL.ground : p.snap && p.snap !== 'tol' ? `${SNAP_LABEL[p.snap]} ${height}` : height;
  };

  // The box under the cursor, outlined over the forecast; its chip leads the rows.
  const outline = (p: RoutePick) => {
    const zone = routeBoxAt(scale, input.airspace ?? [], columns[p.index]!.atM, p.heightM);
    box?.setAttribute('visibility', zone ? 'inherit' : 'hidden');
    if (box && zone) {
      box.toggleAttribute('data-nogo', isNoGo(zone));
      box.toggleAttribute('data-caution', isCaution(zone));
      const rect = routeBoxRect(scale, x, zone);
      for (const key of ['x', 'y', 'width', 'height'] as const) box.firstElementChild!.setAttribute(key, String(rect[key]));
    }
    return zone?.tag;
  };

  const paint = (p: RoutePick, touch: boolean) => {
    const column = columns[p.index];
    if (!column || !svg) return;
    const hot = outline(p);
    side = paintCursor(parts, {
      x: x(column.atM), y: y(p.heightM), top: scale.top, bottom: scale.bottom, left: layout.left, right: layout.right,
      tolY: p.snap !== 'tol' && column.liftMslM !== null && !column.pending ? y(column.liftMslM) : null,
      paintCallout: maxHeight => {
        const size = paintTile({
          aglText: header(p), mslText: `${formatQuantity(p.heightM, 'elevation', undefined, system)} MSL`, useTol: p.snap === 'tol',
          time: timeOf(column), reading: routeReading(column, p.heightM, input), unitSystem: system
        });
        const rows = airspaceRows(zonesAt(p.index), size.height, size.width, maxHeight - size.height, hot);
        showRows?.(rows.markup);
        return { width: size.width, height: size.height + rows.height };
      },
      bounds: { left: 0, top: 0, right: input.width, bottom: input.height }, ceilingSamples, preferredSide: side, touchMode: touch
    });
  };

  const hide = () => { for (const node of [parts.group, parts.tolRing, box]) node?.setAttribute('visibility', 'hidden'); };

  const describe = (p: RoutePick) => {
    const column = columns[p.index]!, climb = routeClimb(column, p.heightM).estimatedClimbMps;
    const hot = routeBoxAt(scale, input.airspace ?? [], column.atM, p.heightM)?.tag;
    const airspace = zonesAt(p.index).filter(zone => !zone.above)
      .sort((a, b) => Number(b.tag === hot) - Number(a.tag === hot))
      .map(zone => zone.flFloor ? `${zoneName(zone.tag)}, ${FL_FLOOR_NOTE}` : zoneName(zone.tag));
    // AGL counts from the highest ground in the column's stretch: said in full, as the tile has no room for it.
    const said = header(p).replace(/ AGL$/, ' above the highest ground');
    return [reached(input, column.atM) ? timeOf(column) : 'Not reached', p.snap === 'tol' && !(column.cloudBaseM !== null && column.liftMslM !== null && column.cloudBaseM < column.liftMslM) ? `Top of lift ${said}`.trim() : said, `${formatQuantity(p.heightM, 'elevation', undefined, system)} MSL`,
      climb ? `Climb ${formatQuantity(climb, 'lift', 1, system)}` : null, ...airspace].filter(Boolean).join(', ');
  };

  return { pick, step, near, paint, hide, describe };
}
