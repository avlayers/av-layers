import { sampleStatusName, SUPPORT_OVERDEVELOPED, type LayerId } from '@av/contracts/layers';
import { cappedPeakNetClimbMps, cloudBaseM, pilotCeiling } from '@av/contracts/units';
import { CONVECTION_RESOLVING_SPACING_M, PARAMETERISED_TWO_STAR_MM_H, RESOLVING_TWO_STAR_MM_H } from '@av/soaring/parameters';
import { windFromComponents, type StarFactor } from '@av/soaring';
import { gridSpacingM, nearerContributor, nearestSampleCell, prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { planPreparedSample, publishedReduction, sampleCells, sampleScratch, type Cell } from '@av/contracts/sample-reduction';
import { routePackLayout, ROUTE_LAYERS, ROUTE_NATIVE_LAYERS, ROUTE_PACK_NULL, ROUTE_PACK_SIDE, type RoutePack } from '@av/contracts/route-pack';
import type { FrameSample, FrameSampleLayer, PinnedBuild } from './client-types.ts';
import { assessHour, completeHourChecks, type Advisory, type CautionId, type Hazard } from './client-assessment.ts';

// Kept apart from client-view.ts so the route planner's reader loads with the planner, not at startup.

const ROUTE_CAUTION_STARS = 2;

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
  /** Corroborated low-cloud deck (`HourAssessment.lowCloud`). */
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
  /** Further warnings at the same hour, before the route applies each warning's time support. */
  readonly otherHazards?: readonly StarFactor[];
  /** Non-hazard advisories from `assessHour` (`unstable`, `storm-risk`, `wet`). */
  readonly advisories: readonly Advisory[];
  readonly cautions?: readonly CautionId[];
  readonly stormLevel?: 1 | 2 | 3;
  /** Sub-hazard rain or wind/gust star cap from `assessHour` (`rain`, or `gusts` / `wind-low` / `wind-aloft` at `<= 2★`), else null. */
  readonly weatherCap?: RouteWeatherCap | null;
  /** The snapshot or its trailing weather could not be fully checked. */
  readonly hazardChecksIncomplete?: boolean;
  /** A missing check can affect the trailing rain or gust interval even outside the snapshot. */
  readonly trailingChecksIncomplete?: boolean;
  /** True when the 15 km hazard neighbourhood clipped a grid edge or missing donor (`HourAssessment.boundaryIncomplete`). */
  readonly boundaryIncomplete?: boolean;
  /** Surface temperature and dew point, °C; total and low cloud cover, %; rain, mm/h. */
  readonly surfaceTempC: number | null;
  readonly dewPointC: number | null;
  readonly cloudCoverPercent: number | null;
  readonly lowCloudPercent: number | null;
  readonly precipMmHr: number | null;
}

const routeHazard = ({ id }: Hazard): StarFactor => id === 'storm-ring' ? 'storm-nearby' : id;

export function routeSampleValues(frame: Pick<FrameSample, 'layers'>, build: PinnedBuild | null = null): RouteSampleValues {
  const read = (layer: LayerId) => frame.layers[layer]?.status === 'valid' ? frame.layers[layer].value : null;
  const msl = frame.layers['usable-lift-msl'], wStar = read('thermal-velocity'), thermal = frame.layers['thermal-velocity'];
  const support = thermal?.status === 'valid' || thermal?.status === 'no-usable-lift' ? thermal.support : 0;
  const noLift = msl?.status === 'no-usable-lift' || frame.layers['usable-lift-agl']?.status === 'no-usable-lift';
  const wind = windFromComponents(read('bl-mean-wind-u'), read('bl-mean-wind-v'));
  const hour = assessHour(frame, build), first = hour.hazards[0];
  const hazard = first ? routeHazard(first)
    : hour.factor === 'hazard-data-missing' ? hour.factor : hour.status === 'hazard' ? hour.factor ?? 'unknown'
    : hour.status === 'valid' && hour.factor !== null ? null : 'hazard-data-missing';
  // The rating shares one missing-input bit for gust, rain and CAPE. A pack cannot disambiguate it.
  const unresolved = hour.hazardInputs === 'missing';
  const missing = (state: 'missing' | 'unread' | 'value') => state === 'missing' || (state === 'unread' && hour.hazardInputs === 'unknown');
  const gustTrailing = build?.manifest.descriptors.layers['wind-gust-10m']?.timeSupport === 'interval-maximum';
  const trailingChecksIncomplete = unresolved
    || (gustTrailing && missing(hour.gust.state))
    || (build?.manifest.descriptors.layers['precip-rate']?.timeSupport === 'interval-mean' && missing(hour.rain.state));
  const hazardChecksIncomplete = hazard !== 'hazard-data-missing' && !completeHourChecks(hour);
  const liftMslM = noLift ? null : read('usable-lift-msl'), liftAglM = noLift ? null : read('usable-lift-agl');
  const baseM = cloudBaseM(read('surface-lcl-msl'), support);
  const precipMmHr = read('precip-rate');
  const nativeGrid = build?.manifest.surfaces.find(surface => surface.kind === 'native')?.grid;
  const rainCapMmHr = nativeGrid && gridSpacingM(nativeGrid) <= CONVECTION_RESOLVING_SPACING_M
    ? RESOLVING_TWO_STAR_MM_H : PARAMETERISED_TWO_STAR_MM_H;
  const cautionCap = (hour.status !== 'valid' && gustTrailing ? hour.cautions?.find(id => id !== 'gusts') : undefined)
    ?? hour.cautions?.[0] ?? null;
  const weatherCap: RouteWeatherCap | null =
    hour.status !== 'valid' ? cautionCap
      : (hour.factor === 'rain' && hour.stars !== null && hour.stars <= ROUTE_CAUTION_STARS)
        || hour.advisories.includes('wet')
        || (precipMmHr !== null && precipMmHr >= rainCapMmHr) ? 'rain'
      : (hour.factor === 'gusts' || hour.factor === 'wind-low' || hour.factor === 'wind-aloft') && hour.stars !== null && hour.stars <= ROUTE_CAUTION_STARS ? hour.factor
      : cautionCap;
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
    ...(hour.cautions?.length ? { cautions: hour.cautions } : {}),
    ...(first?.id === 'storm' && first.level ? { stormLevel: first.level } : {}),
    ...(hour.hazards.length > 1 ? { otherHazards: hour.hazards.slice(1).map(routeHazard) } : {}),
    ...(trailingChecksIncomplete ? { trailingChecksIncomplete: true } : {}),
    ...(hazardChecksIncomplete ? { hazardChecksIncomplete: true } : {}),
    ...(hour.boundaryIncomplete ? { boundaryIncomplete: true } : {}),
    surfaceTempC: read('sfc-temp-c'), dewPointC: read('sfc-dewpoint-c'), cloudCoverPercent: read('cloud-cover-total'),
    lowCloudPercent: read('cloud-cover-low'), precipMmHr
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
type RoutePackRead = { readonly neighbours: readonly Neighbour[]; readonly frame: number; readonly frameId: string; readonly nativeCell: number | null } | null;

const geometries = new WeakMap<Grid, { grid: Grid; geometry: GridGeometry } | null>();
function preparedGrid(source: Grid) {
  let prepared = geometries.get(source);
  if (prepared === undefined) {
    // The regular fast path also reads the grid directly. Pin it with its prepared projection.
    const grid = { ...source };
    try { prepared = { grid, geometry: prepareGridGeometry(grid) }; } catch { prepared = null; }
    geometries.set(source, prepared);
  }
  return prepared;
}
const offsets = new WeakMap<readonly (string | number)[], Map<string | number, number>>();

function offset(items: readonly (string | number)[], item: string | number) {
  let index = offsets.get(items);
  if (!index) {
    index = new Map();
    for (let i = items.length - 1; i >= 0; i--) index.set(items[i]!, i);
    offsets.set(items, index);
  }
  return index.get(item) ?? -1;
}

/** The packs `points` need and where each point reads in them; a point with a null frame or off the grid reads nothing. */
export function routePackReads(build: PinnedBuild, points: readonly { lat: number; lon: number; frame: string | null }[]): { reads: RoutePackRead[]; packs: RoutePackKey[] } {
  const layout = routePackLayout(build.manifest), packs = new Map<string, RoutePackKey>();
  const prepared = layout && preparedGrid(layout.grid);
  if (!layout || !prepared) return { reads: points.map(() => null), packs: [] };
  const { grid, geometry } = prepared, { width } = grid, scratch = sampleScratch(), days = layout.slots;
  const native = build.manifest.surfaces.find(surface => surface.kind === 'native');
  const donorGrid = native && preparedGrid(native.grid);
  const reads = points.map(point => {
    if (point.frame === null) return null;
    const slot = days.get(point.frame);
    if (!slot) return null;
    const { day, frame } = slot;
    const plan = planPreparedSample(grid, geometry, point.lat, point.lon, scratch);
    if (!plan) return null;
    const neighbours: Neighbour[] = [];
    for (const { row, column, weight } of plan.contributors) {
      const block: [number, number] = [Math.floor(column / ROUTE_PACK_SIDE), Math.floor(row / ROUTE_PACK_SIDE)], key = `${block[0]},${block[1]},${day}`;
      if (!packs.has(key)) packs.set(key, { block, day, key });
      const columns = Math.min(ROUTE_PACK_SIDE, width - block[0] * ROUTE_PACK_SIDE);
      neighbours.push({ pack: key, index: (row % ROUTE_PACK_SIDE) * columns + (column % ROUTE_PACK_SIDE), row, column, weight });
    }
    const donor = donorGrid ? nearestSampleCell(donorGrid.grid, point.lat, point.lon, donorGrid.geometry) : null;
    return { neighbours, frame, frameId: point.frame, nativeCell: donor ? donor.row * donorGrid!.grid.width + donor.column : null };
  });
  return { reads, packs: [...packs.values()] };
}

/**
 * The route values at `read` from loaded `packs`, reduced from the cells around it as `/samples` reduces them; null
 * unless every neighbour has the pinned build and frame.
 */
export function routePackValues(build: PinnedBuild, read: RoutePackRead, packs: ReadonlyMap<string, RoutePack>): RouteSampleValues | null {
  return packValues(build, read, packs, ROUTE_LAYERS);
}

const HAZARD_LAYERS = ['usable-lift-msl', ...ROUTE_NATIVE_LAYERS, 'precip-rate', 'usable-lift-agl'] as const;

/** Crossed cells need coverage and hazards only. The flight profile still reads wind, climb and ceiling. */
export function routePackHazardValues(build: PinnedBuild, read: RoutePackRead, packs: ReadonlyMap<string, RoutePack>) {
  return packValues(build, read, packs, HAZARD_LAYERS);
}

function packValues(build: PinnedBuild, read: RoutePackRead, packs: ReadonlyMap<string, RoutePack>, wanted: readonly LayerId[]): RouteSampleValues | null {
  if (!read?.neighbours.length) return null;
  const frame = read.frame, fine = routePackLayout(build.manifest)?.isNative === false;
  let nativeDonors = false, legacy = false;
  for (const neighbour of read.neighbours) {
    const pack = packs.get(neighbour.pack);
    if (pack?.buildId !== build.manifest.buildId || pack.frames[frame] !== read.frameId) return null;
    if (fine && pack.version === 2) nativeDonors = true;
    if (fine && pack.version === 1) legacy = true;
  }
  const layers: Record<string, FrameSampleLayer> = {};
  for (const layer of wanted) {
    // An AGL no-lift flag still establishes coverage where MSL is missing.
    if (wanted === HAZARD_LAYERS && layer === 'usable-lift-agl') {
      const msl = layers['usable-lift-msl']?.status;
      if (msl === 'valid' || msl === 'no-usable-lift') continue;
    }
    let neighbours = read.neighbours;
    const categorical = (ROUTE_NATIVE_LAYERS as readonly string[]).includes(layer);
    if (categorical && nativeDonors) {
      for (const neighbour of read.neighbours) {
        const pack = packs.get(neighbour.pack)!, native = pack.native;
        if (!native || read.nativeCell === null) continue;
        const cell = offset(native.cells, read.nativeCell), l = offset(native.layers, layer);
        if (cell < 0 || l < 0) continue;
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
      const pack = packs.get(n.pack)!, l = offset(pack.layers, layer);
      if (l < 0) return null;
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
  if (legacy) {
    const { otherHazards: _, hazardChecksIncomplete: __, ...rest } = value;
    const hazard = isHazard(value) ? 'unknown' : 'hazard-data-missing';
    return { ...rest, hazard, ...(hazard === 'unknown' && value.hazardChecksIncomplete ? { hazardChecksIncomplete: true } : {}), advisories: [], weatherCap: null };
  }
  return value;
}
