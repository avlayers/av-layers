import { sampleStatusName, SUPPORT_OVERDEVELOPED, type LayerId } from '@av/contracts/layers';
import { cappedPeakNetClimbMps, cloudBaseM, pilotCeiling } from '@av/contracts/units';
import { windFromComponents, type StarFactor } from '@av/soaring';
import { nearerContributor, prepareGridGeometry, type GridGeometry } from '@av/contracts/geometry';
import { planSample, publishedReduction, sampleCells, type Cell } from '@av/contracts/sample-reduction';
import { renderedFrames } from '@av/contracts/publication';
import { routePackDays, routePackSurface, ROUTE_LAYERS, ROUTE_NATIVE_LAYERS, ROUTE_PACK_NULL, ROUTE_PACK_SIDE, type RoutePack } from '@av/contracts/route-pack';
import type { FrameSample, FrameSampleLayer, PinnedBuild } from './client-types.ts';
import { assessHour, type Advisory } from './client-assessment.ts';

// Kept apart from client-view.ts so the route planner's reader loads with the planner, not at startup.

/** Sub-hazard weather or wind star cap surfaced on a route sample (`<= 2★` for wind/gusts, or `rain`). */
export type RouteWeatherCap = 'rain' | 'gusts' | 'wind-low' | 'wind-aloft';

/** One route sample at its hour; null where the hour lacks a value. */
export interface RouteSampleValues {
  /** False when the lift top is unavailable or outside the domain: no data, drawn grey. */
  readonly covered: boolean;
  readonly noLift: boolean;
  /** Sun is down at this hour (`factor === 'night'`). */
  readonly night: boolean;
  readonly liftMslM: number | null;
  readonly liftAglM: number | null;
  /** Convective velocity w*, as the Windgram reads it. */
  readonly wStarMps: number | null;
  /** Peak net paraglider climb of the Windgram's dome (`cappedPeakNetClimbMps`): Lenschow peak of w* below cloud base less the 1.2 m/s sink; null at or below zero. */
  readonly climbMps: number | null;
  /** Cloud base where the column forms cumulus, is capped by cloud or spreads out, else null. */
  readonly cloudBaseM: number | null;
  /** The sky spreads out (stratocumulus under the inversion), shading the ground and weakening thermals. */
  readonly overdeveloped: boolean;
  /** Corroborated low cloud deck caps the hour (`HourAssessment.lowCloud`). */
  readonly lowCloud: boolean;
  /** Parcel thermal top and surface condensation level, m MSL: the dome's depth and cap, as the Windgram reads them. */
  readonly thermalTopM: number | null;
  readonly lclM: number | null;
  /** Boundary-layer mean wind. */
  readonly windFromDeg: number | null;
  readonly windMps: number | null;
  /**
   * The hour's first hazard (`assessHour`; a storm in the ring reads `storm-nearby`), else a hazard's factor (`unknown`
   * when its reason is unreadable), `hazard-data-missing` without a complete rating, or null.
   */
  readonly hazard: StarFactor | 'unknown' | null;
  /** Non-hazard advisories from `assessHour` (`unstable`, `storm-risk`, `wet`). */
  readonly advisories: readonly Advisory[];
  /** Sub-hazard rain or wind/gust star cap from `assessHour` (`rain`, or `gusts` / `wind-low` / `wind-aloft` at `<= 2★`), else null. */
  readonly weatherCap?: RouteWeatherCap | null;
  /** Surface temperature and dew point, °C; total and low cloud cover, %; rain, mm/h. */
  readonly surfaceTempC: number | null;
  readonly dewPointC: number | null;
  readonly cloudCoverPercent: number | null;
  readonly lowCloudPercent: number | null;
  readonly precipMmHr: number | null;
}

export function routeSampleValues(frame: Pick<FrameSample, 'layers'>, build: PinnedBuild | null = null): RouteSampleValues {
  const read = (layer: LayerId) => frame.layers[layer]?.status === 'valid' ? frame.layers[layer].value : null;
  const msl = frame.layers['usable-lift-msl'], wStar = read('thermal-velocity'), thermal = frame.layers['thermal-velocity'];
  const support = thermal?.status === 'valid' || thermal?.status === 'no-usable-lift' ? thermal.support : 0;
  const noLift = msl?.status === 'no-usable-lift' || frame.layers['usable-lift-agl']?.status === 'no-usable-lift';
  const wind = windFromComponents(read('bl-mean-wind-u'), read('bl-mean-wind-v'));
  const hour = assessHour(frame, build), first = hour.hazards[0]?.id;
  const hazard = first ? (first === 'storm-ring' ? 'storm-nearby' : first)
    : hour.factor === 'hazard-data-missing' ? hour.factor : hour.status === 'hazard' ? hour.factor ?? 'unknown'
    : hour.status === 'valid' && hour.factor !== null ? null : 'hazard-data-missing';
  const liftMslM = noLift ? null : read('usable-lift-msl'), liftAglM = noLift ? null : read('usable-lift-agl');
  const baseM = cloudBaseM(read('surface-lcl-msl'), support);
  const weatherCap: RouteWeatherCap | null =
    hour.status !== 'valid' ? null
      : hour.factor === 'rain' ? 'rain'
      : (hour.factor === 'gusts' || hour.factor === 'wind-low' || hour.factor === 'wind-aloft') && hour.stars !== null && hour.stars <= 2 ? hour.factor
      : null;
  return {
    covered: msl?.status === 'valid' || noLift, noLift, night: hour.factor === 'night',
    liftMslM, liftAglM,
    wStarMps: noLift ? null : wStar,
    climbMps: noLift ? null : cappedPeakNetClimbMps(wStar, liftMslM, liftAglM, baseM),
    cloudBaseM: baseM,
    overdeveloped: (support & SUPPORT_OVERDEVELOPED) !== 0 || hour.factor === 'spreading-out',
    lowCloud: hour.lowCloud,
    thermalTopM: noLift ? null : read('thermal-top-msl'), lclM: read('surface-lcl-msl'),
    windFromDeg: wind.directionDeg, windMps: wind.speedMps, hazard, advisories: hour.advisories, weatherCap,
    surfaceTempC: read('sfc-temp-c'), dewPointC: read('sfc-dewpoint-c'), cloudCoverPercent: read('cloud-cover-total'),
    lowCloudPercent: read('cloud-cover-low'), precipMmHr: read('precip-rate')
  };
}

/** Evaluated hazards take precedence over incomplete weather. */
export const isHazard = (value: RouteSampleValues | null | undefined): boolean => !!value?.hazard && value.hazard !== 'hazard-data-missing';

/** The usable ceiling in m MSL (`pilotCeiling`): the top of lift, held under cloud base. */
export const usableCeilingM = (value: Pick<RouteSampleValues, 'liftMslM' | 'cloudBaseM'> | null | undefined): number | null =>
  value ? pilotCeiling(value.liftMslM, value.cloudBaseM)?.m ?? null : null;

/** A pack a route needs: block `block` of the build's route grid over `routePackDays`' day `day`. */
export interface RoutePackKey { readonly block: readonly [number, number]; readonly day: number; readonly key: string }

interface Neighbour { readonly pack: string; readonly index: number; readonly row: number; readonly column: number; readonly weight: number }
/** Where one point reads: the grid cells around it in the packs of its hour, or null off the grid. */
type RoutePackRead = { readonly neighbours: readonly Neighbour[]; readonly frame: number; readonly frameId: string; readonly validMs: number; readonly nativeCell: number | null } | null;

const geometries = new WeakMap<object, GridGeometry | null>();
const dayPlans = new WeakMap<object, ReturnType<typeof routePackDays>>();

/** The packs `points` need and where each point reads in them; a point with a null frame or off the grid reads nothing. */
export function routePackReads(build: PinnedBuild, points: readonly { lat: number; lon: number; frame: string | null }[]): { reads: RoutePackRead[]; packs: RoutePackKey[] } {
  const grid = routePackSurface(build.manifest.surfaces)?.grid, packs = new Map<string, RoutePackKey>();
  if (!grid) return { reads: points.map(() => null), packs: [] };
  let geometry = geometries.get(grid);
  if (geometry === undefined) { try { geometry = prepareGridGeometry(grid); } catch { geometry = null; } geometries.set(grid, geometry); }
  const { width, height } = grid, frames = renderedFrames(build.manifest), frameIds = frames.map(frame => frame.id);
  let days = dayPlans.get(build.manifest);
  if (!days) dayPlans.set(build.manifest, days = routePackDays(frames, grid));
  const reads = points.map(point => {
    const frameIndex = point.frame === null ? -1 : frameIds.indexOf(point.frame), at = frameIndex < 0 ? null : geometry?.geographicToGrid(point.lat, point.lon);
    if (!at || at.y < 0 || at.y > height - 1 || (!grid.wrapLongitude && (at.x < 0 || at.x > width - 1))) return null;
    const x = grid.wrapLongitude ? ((at.x % width) + width) % width : at.x;
    const i0 = Math.floor(x), j0 = Math.floor(at.y), fx = x - i0, fy = at.y - j0, day = days.findIndex(([first, count]) => frameIndex < first + count);
    const neighbours: Neighbour[] = [];
    // The cells and weights `planSample` takes.
    for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      if ((di && fx === 0) || (dj && fy === 0)) continue;
      const column = (i0 + di) % width, row = j0 + dj;
      const block: [number, number] = [Math.floor(column / ROUTE_PACK_SIDE), Math.floor(row / ROUTE_PACK_SIDE)], key = `${block[0]},${block[1]},${day}`;
      if (!packs.has(key)) packs.set(key, { block, day, key });
      const columns = Math.min(ROUTE_PACK_SIDE, width - block[0] * ROUTE_PACK_SIDE);
      neighbours.push({ pack: key, index: (row % ROUTE_PACK_SIDE) * columns + (column % ROUTE_PACK_SIDE), row, column, weight: (di ? fx : 1 - fx) * (dj ? fy : 1 - fy) });
    }
    const native = build.manifest.surfaces.find(surface => surface.kind === 'native');
    const contributors = native ? planSample(native.grid, point.lat, point.lon)?.contributors : undefined;
    const donor = contributors?.reduce((best, cell) => nearerContributor(cell.weight, cell.row, cell.column, best.weight, best.row, best.column) ? cell : best);
    return { neighbours, frame: frameIndex - days[day]![0], frameId: point.frame!, validMs: Date.parse(frames[frameIndex]!.validTime), nativeCell: donor?.index ?? null };
  });
  return { reads, packs: [...packs.values()] };
}

/** Frame index in `pack` matching `read`: exact index/id on the pinned build, or valid-time aligned on a fallback build. */
function packFrameIndex(build: PinnedBuild, pack: RoutePack, read: NonNullable<RoutePackRead>): number {
  if (pack.buildId === build.manifest.buildId) return pack.frames[read.frame] === read.frameId ? read.frame : -1;
  if (!pack.cycle) return -1;
  const hours = (read.validMs - Date.parse(pack.cycle)) / 3_600_000;
  if (!Number.isInteger(hours) || hours < 0) return -1;
  return pack.frames.indexOf(`f${hours < 1000 ? `${1000 + hours}`.slice(1) : hours}`);
}

/**
 * The route values at `read` from loaded `packs`, reduced from the cells around it as `/samples` reduces them; null
 * when it reads nothing, a pack is missing, or neighbours come from different builds.
 */
export function routePackValues(build: PinnedBuild, read: RoutePackRead, packs: ReadonlyMap<string, RoutePack>): RouteSampleValues | null {
  if (!read || !read.neighbours.length) return null;
  const first = packs.get(read.neighbours[0]!.pack);
  if (!first || read.neighbours.some(n => { const pack = packs.get(n.pack); return !pack || pack.buildId !== first.buildId; })) return null;
  const layers: Record<string, FrameSampleLayer> = {};
  for (const layer of ROUTE_LAYERS) {
    let neighbours = read.neighbours;
    const categorical = (ROUTE_NATIVE_LAYERS as readonly string[]).includes(layer), fine = routePackSurface(build.manifest.surfaces)?.kind === 'fine';
    if (categorical && fine && read.neighbours.some(n => packs.get(n.pack)?.version === 2)) {
      for (const neighbour of read.neighbours) {
        const pack = packs.get(neighbour.pack)!, native = pack.native, cell = read.nativeCell === null ? -1 : native?.cells.indexOf(read.nativeCell) ?? -1;
        const l = native?.layers.indexOf(layer) ?? -1, frame = packFrameIndex(build, pack, read);
        if (!native || cell < 0 || l < 0 || frame < 0) continue;
        const i = (l * pack.frames.length + frame) * native.cells.length + cell, raw = native.values[i]!;
        let sample;
        try { sample = sampleCells({ contributors: [{ index: cell, row: 0, column: 0, weight: 1 }] }, [{ value: raw === ROUTE_PACK_NULL ? NaN : raw / native.scales[l]!, flags: native.flags[i]! }], publishedReduction(layer, build.manifest.descriptors.layers[layer])); }
        catch { continue; }
        layers[layer] = { ...sample, status: sampleStatusName(sample.status, layer) } as FrameSampleLayer;
        break;
      }
      if (layers[layer]) continue;
      const nearest = neighbours.reduce((best, cell) => nearerContributor(cell.weight, cell.row, cell.column, best.weight, best.row, best.column) ? cell : best);
      if (packs.get(nearest.pack)!.version !== 1) continue;
      neighbours = [{ ...nearest, weight: 1 }];
    }
    const cells = neighbours.map(n => {
      const pack = packs.get(n.pack)!, l = pack.layers.indexOf(layer), frame = packFrameIndex(build, pack, read);
      if (l < 0 || frame < 0) return null;
      const i = (l * pack.frames.length + frame) * pack.columns * pack.rows + n.index, raw = pack.values[i]!;
      return { flags: pack.flags[i]!, value: raw === ROUTE_PACK_NULL ? NaN : raw / pack.scales[l]! };
    });
    if (cells.some(cell => !cell)) continue;
    let sample;
    try { sample = sampleCells({ contributors: neighbours }, cells as Cell[], publishedReduction(layer, build.manifest.descriptors.layers[layer])); }
    catch { continue; }
    layers[layer] = { ...sample, status: sampleStatusName(sample.status, layer) } as FrameSampleLayer;
  }
  const value = routeSampleValues({ layers }, build);
  // Version 1 fine packs resampled categorical donors. Preserve a warning; completeness requires native data.
  if (routePackSurface(build.manifest.surfaces)?.kind === 'fine' && read.neighbours.some(n => packs.get(n.pack)?.version === 1)) {
    return { ...value, hazard: isHazard(value) ? 'unknown' : 'hazard-data-missing', advisories: [], weatherCap: null };
  }
  return value;
}
