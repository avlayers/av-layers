import { SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED, type LayerId } from '@av/contracts/layers';
import { decodeStarReason, LENSCHOW_F_MAX, SINK_RATE_MPS, windFromComponents, type StarFactor } from '@av/soaring';
import { prepareGridGeometry, type GridGeometry } from '@av/contracts/geometry';
import { sampleStatusName } from '@av/contracts/layers';
import { routePackLattice, ROUTE_LAYERS, ROUTE_PACK_FRAMES, ROUTE_PACK_NULL, ROUTE_PACK_SIDE, type RoutePack } from '@av/contracts/route-pack';
import type { FrameSample, FrameSampleLayer, PinnedBuild } from './client-types.ts';

// Kept apart from client-view.ts so the route planner's reader loads with the planner, not at startup.

/** One route sample at its hour; null where the hour lacks a value. */
export interface RouteSampleValues {
  /** False when the lift top is unavailable or outside the domain: no data, drawn grey. */
  readonly covered: boolean;
  readonly noLift: boolean;
  readonly liftMslM: number | null;
  readonly liftAglM: number | null;
  /** Convective velocity w*, as the Windgram reads it. */
  readonly wStarMps: number | null;
  /** Peak net paraglider climb of the Windgram's dome: Lenschow peak of w* less the 1.2 m/s sink; null at or below zero. */
  readonly climbMps: number | null;
  /** Cloud base where the column forms cumulus, is capped by cloud or spreads out, else null. */
  readonly cloudBaseM: number | null;
  /** The sky spreads out (stratocumulus under the inversion), shading the ground and weakening thermals. */
  readonly overdeveloped: boolean;
  /** Parcel thermal top and surface condensation level, m MSL: the dome's depth and cap, as the Windgram reads them. */
  readonly thermalTopM: number | null;
  readonly lclM: number | null;
  /** Boundary-layer mean wind. */
  readonly windFromDeg: number | null;
  readonly windMps: number | null;
  /** The star rating's hazard at this hour, or null. */
  readonly hazard: StarFactor | null;
  /** Surface temperature and dew point, °C; total and low cloud cover, %; rain, mm/h. */
  readonly surfaceTempC: number | null;
  readonly dewPointC: number | null;
  readonly cloudCoverPercent: number | null;
  readonly lowCloudPercent: number | null;
  readonly precipMmHr: number | null;
}

export function routeSampleValues(frame: Pick<FrameSample, 'layers'>): RouteSampleValues {
  const read = (layer: LayerId) => frame.layers[layer]?.status === 'valid' ? frame.layers[layer].value : null;
  const msl = frame.layers['usable-lift-msl'], wStar = read('thermal-velocity'), thermal = frame.layers['thermal-velocity'];
  const support = thermal?.status === 'valid' || thermal?.status === 'no-usable-lift' ? thermal.support : 0;
  const noLift = msl?.status === 'no-usable-lift' || frame.layers['usable-lift-agl']?.status === 'no-usable-lift';
  const peak = wStar === null ? null : wStar * LENSCHOW_F_MAX - SINK_RATE_MPS;
  const wind = windFromComponents(read('bl-mean-wind-u'), read('bl-mean-wind-v'));
  const star = frame.layers['star-rating'], reason = frame.layers['star-rating-reason'];
  const hazard = star?.status === 'hazard' ? (reason?.status === 'valid' && reason.value !== null ? decodeStarReason(reason.value).factor : null) ?? 'storm' : null;
  return {
    covered: msl?.status === 'valid' || noLift, noLift,
    liftMslM: noLift ? null : read('usable-lift-msl'), liftAglM: noLift ? null : read('usable-lift-agl'),
    wStarMps: noLift ? null : wStar,
    climbMps: peak !== null && peak > 0 && !noLift ? peak : null,
    cloudBaseM: support & (SUPPORT_CUMULUS | SUPPORT_OVERDEVELOPED | SUPPORT_CLOUD_CAPPED) ? read('surface-lcl-msl') : null,
    overdeveloped: (support & SUPPORT_OVERDEVELOPED) !== 0,
    thermalTopM: noLift ? null : read('thermal-top-msl'), lclM: read('surface-lcl-msl'),
    windFromDeg: wind.directionDeg, windMps: wind.speedMps, hazard,
    surfaceTempC: read('sfc-temp-c'), dewPointC: read('sfc-dewpoint-c'), cloudCoverPercent: read('cloud-cover-total'),
    lowCloudPercent: read('cloud-cover-low'), precipMmHr: read('precip-rate')
  };
}

/** A pack a route needs: `block` of the build's route lattice, frames `chunk * ROUTE_PACK_FRAMES` onward. */
export interface RoutePackKey { readonly block: readonly [number, number]; readonly chunk: number; readonly key: string }

interface Neighbour { readonly pack: string; readonly index: number; readonly weight: number }
/** Where one point reads: its lattice neighbours (heaviest first) in the pack of its hour, or null off the grid. */
export type RoutePackRead = { readonly neighbours: readonly Neighbour[]; readonly frame: number; readonly frameId: string } | null;

/** Layers interpolated between lattice points; the rest (statuses, the star rating and its reason) take the nearest. */
const SMOOTH = new Set<string>(['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'thermal-top-msl', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v']);
const geometries = new WeakMap<object, GridGeometry | null>();

/** The packs `points` need and where each point reads in them; a point with a null frame or off the grid reads nothing. */
export function routePackReads(build: PinnedBuild, points: readonly { lat: number; lon: number; frame: string | null }[]): { reads: RoutePackRead[]; packs: RoutePackKey[] } {
  const native = build.manifest.surfaces.find(surface => surface.kind === 'native'), packs = new Map<string, RoutePackKey>();
  if (!native) return { reads: points.map(() => null), packs: [] };
  let geometry = geometries.get(native.grid);
  if (geometry === undefined) { try { geometry = prepareGridGeometry(native.grid); } catch { geometry = null; } geometries.set(native.grid, geometry); }
  const lattice = routePackLattice(native.grid), frameIds = build.manifest.frames.map(frame => frame.id);
  const reads = points.map(point => {
    const frameIndex = point.frame === null ? -1 : frameIds.indexOf(point.frame), at = frameIndex < 0 ? null : geometry?.geographicToGrid(point.lat, point.lon);
    if (!at || at.y < 0 || at.y > native.grid.height - 1 || (!native.grid.wrapLongitude && (at.x < 0 || at.x > native.grid.width - 1))) return null;
    const u = at.x / lattice.stride, v = at.y / lattice.stride, i0 = Math.floor(u), j0 = Math.floor(v), fx = u - i0, fy = v - j0, chunk = Math.floor(frameIndex / ROUTE_PACK_FRAMES);
    const neighbours: Neighbour[] = [];
    for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const weight = (di ? fx : 1 - fx) * (dj ? fy : 1 - fy);
      if (weight <= 0) continue;
      const i = native.grid.wrapLongitude ? (i0 + di) % lattice.columns : Math.min(lattice.columns - 1, i0 + di), j = Math.min(lattice.rows - 1, j0 + dj);
      const block: [number, number] = [Math.floor(i / ROUTE_PACK_SIDE), Math.floor(j / ROUTE_PACK_SIDE)], key = `${block[0]},${block[1]},${chunk}`;
      if (!packs.has(key)) packs.set(key, { block, chunk, key });
      const columns = Math.min(ROUTE_PACK_SIDE, lattice.columns - block[0] * ROUTE_PACK_SIDE);
      neighbours.push({ pack: key, index: (j % ROUTE_PACK_SIDE) * columns + (i % ROUTE_PACK_SIDE), weight });
    }
    neighbours.sort((a, b) => b.weight - a.weight);
    return { neighbours, frame: frameIndex % ROUTE_PACK_FRAMES, frameId: point.frame! };
  });
  return { reads, packs: [...packs.values()] };
}

/** The route values at `read` from loaded `packs`, or null when it reads nothing or a pack is missing. */
export function routePackValues(read: RoutePackRead, packs: ReadonlyMap<string, RoutePack>): RouteSampleValues | null {
  if (!read || read.neighbours.some(n => !packs.has(n.pack))) return null;
  const nearest = read.neighbours[0]!, layers: Record<string, FrameSampleLayer> = {};
  for (const layer of ROUTE_LAYERS) {
    const at = (n: Neighbour) => {
      const pack = packs.get(n.pack)!, l = pack.layers.indexOf(layer);
      if (l < 0 || pack.frames[read.frame] !== read.frameId) return null;
      const i = (l * pack.frames.length + read.frame) * pack.columns * pack.rows + n.index, raw = pack.values[i]!;
      return { flags: pack.flags[i]!, value: raw === ROUTE_PACK_NULL ? null : raw / pack.scales[l]! };
    };
    const own = at(nearest);
    if (!own) continue;
    let value = own.value;
    if (SMOOTH.has(layer) && (own.flags & 3) === 0 && read.neighbours.length > 1) {
      let sum = 0, weight = 0;
      for (const n of read.neighbours) { const other = at(n); if (!other || (other.flags & 3) !== 0 || other.value === null) { weight = 0; break; } sum += other.value * n.weight; weight += n.weight; }
      if (weight > 0) value = sum / weight;
    }
    layers[layer] = { status: sampleStatusName(own.flags & 3, layer), value, support: own.flags & ~3, interpolated: read.neighbours.length > 1 } as FrameSampleLayer;
  }
  return routeSampleValues({ layers });
}
