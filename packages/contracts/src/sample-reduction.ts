import { CELL_BYTES } from './format.js';
import {
  isValidGridGeometry, LAMBERT_GRID_FIELDS, locateSampleCell, nearerContributor,
  prepareGridGeometry, ROTATED_GRID_FIELDS, type Grid, type GridGeometry,
  type LambertConformalGrid, type RotatedLatLonGrid
} from './geometry.js';
import {
  CLOUD_SUPPORT_MASK, CONVERGENCE_LAYER_IDS, LAYERS, STAR_RATING_LAYER_IDS, STATUS_MASK, STATUS_NO_LIFT,
  STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_MASK, type LayerId, type LayerSpec
} from './layers.js';

const NON_CLOUD_SUPPORT_MASK = SUPPORT_MASK & ~CLOUD_SUPPORT_MASK;

/**
 * `noLiftUnknown`: no-lift marks a cell that was not evaluated, so it has no value to blend and a mixed sample takes its nearest cell.
 * `nearest`: values are steps or codes, so every sample takes its nearest cell.
 */
export type ReductionSpec = Pick<LayerSpec, 'supportsNoLift' | 'supportsLiftFlags' | 'noLiftSampleValue' | 'zeroOnNoLiftInterpolation'>
  & { readonly noLiftUnknown?: boolean; readonly nearest?: boolean };
type SpecMarks = Pick<ReductionSpec, 'noLiftUnknown' | 'nearest'>;

const LAYER_MARKS: Partial<Record<LayerId, SpecMarks>> = /* @__PURE__ */ (() => Object.fromEntries([
  ...CONVERGENCE_LAYER_IDS.map(id => [id, { noLiftUnknown: true }]),
  ...[...STAR_RATING_LAYER_IDS, 'storm-level'].map(id => [id, { nearest: true }])
]))();
const MARKED_SPECS: Partial<Record<LayerId, ReductionSpec>> = /* @__PURE__ */ (() => Object.fromEntries(
  Object.entries(LAYER_MARKS).map(([id, marks]) => [id, { ...LAYERS[id as LayerId], ...marks }])
))();
const reductionSpec = (layer: LayerId | ReductionSpec): ReductionSpec =>
  typeof layer === 'string' ? MARKED_SPECS[layer] ?? LAYERS[layer] : layer;

const marked = /* @__PURE__ */ new WeakMap<ReductionSpec, ReductionSpec>();
/**
 * How to sample `layer` under the `spec` a build published for it (`sampleCells`): convergence layers sample no-lift
 * as not evaluated, and star rating and storm level layers take the nearest cell.
 */
export function publishedReduction(layer: LayerId, spec: ReductionSpec): ReductionSpec {
  const marks = LAYER_MARKS[layer];
  if (!marks) return spec;
  let result = marked.get(spec);
  if (!result) marked.set(spec, result = { ...spec, ...marks });
  return result;
}

export interface Cell { value: number; flags: number }
interface Contributor { index: number; row: number; column: number; weight: number }
export interface SamplePlan { contributors: Contributor[]; byteRange: { offset: number; length: number } }
export interface Sample { value: number | null; status: number; support: number; interpolated: boolean }

const contributor = (): Contributor => ({ row: 0, column: 0, index: 0, weight: 0 });
const emptyPlan = (): SamplePlan => ({ contributors: [], byteRange: { offset: 0, length: 0 } });

/** A scratch plan lasts until the next sample in the same slot. */
export function sampleScratch() {
  const location = { column: 0, row: 0, fractionX: 0, fractionY: 0 };
  return { location, cells: Array.from({ length: 4 }, contributor), plan: emptyPlan() };
}

function reductionBuffer(length: number) {
  return {
    values: new Float64Array(length), flags: new Uint8Array(length),
    weights: new Float64Array(length), rows: new Float64Array(length), columns: new Float64Array(length)
  };
}

function reduceCells(cells: ReturnType<typeof reductionBuffer>, count: number, spec: ReductionSpec, out: Sample, retainNoLiftValue = false): void {
  const { values, flags, weights, rows, columns } = cells;
  let takeNearest = false, finite = true, allNoLift = true, support = 0, noLiftWeight = 0, nearest = 0;
  for (let i = 0; i < count; i++) {
    const flag = flags[i]!, status = flag & STATUS_MASK;
    if ((!spec.supportsNoLift && status === STATUS_NO_LIFT) || (!spec.supportsLiftFlags && (flag & SUPPORT_MASK) !== 0)) {
      throw new RangeError('rain cell has lift status or support');
    }
    takeNearest ||= !!spec.nearest || status >= STATUS_UNAVAILABLE || (!!spec.noLiftUnknown && status === STATUS_NO_LIFT);
    finite &&= Number.isFinite(values[i]);
    allNoLift &&= status === STATUS_NO_LIFT;
    if (status === STATUS_NO_LIFT) noLiftWeight += weights[i]!;
    if (i > 0 && nearerContributor(weights[i]!, rows[i]!, columns[i]!, weights[nearest]!, rows[nearest]!, columns[nearest]!)) nearest = i;
    support |= flag & NON_CLOUD_SUPPORT_MASK;
  }
  if (takeNearest) {
    const flag = flags[nearest]!, status = flag & STATUS_MASK;
    const retain = status === STATUS_VALID || (retainNoLiftValue && status === STATUS_NO_LIFT);
    if (retain && !Number.isFinite(values[nearest])) throw new RangeError('known cell has non-finite value');
    out.value = retain ? values[nearest]! : status === STATUS_NO_LIFT ? spec.noLiftSampleValue : null;
    out.status = status; out.support = flag & SUPPORT_MASK; out.interpolated = false;
    return;
  }
  if (!finite) throw new RangeError('known cell has non-finite value');
  if (count === 1) {
    const status = flags[0]! & STATUS_MASK;
    out.value = status === STATUS_VALID || retainNoLiftValue ? values[0]! : spec.noLiftSampleValue;
    out.status = status; out.support = flags[0]! & SUPPORT_MASK; out.interpolated = false;
    return;
  }
  out.support = support | (flags[nearest]! & CLOUD_SUPPORT_MASK); out.interpolated = true;
  const noLift = spec.supportsNoLift && (allNoLift || noLiftWeight > 0.5);
  if (noLift && !retainNoLiftValue) { out.value = spec.noLiftSampleValue; out.status = STATUS_NO_LIFT; return; }
  let value = 0;
  for (let i = 0; i < count; i++) {
    const isNoLift = (flags[i]! & STATUS_MASK) === STATUS_NO_LIFT;
    value += (spec.zeroOnNoLiftInterpolation && isNoLift ? 0 : values[i]!) * weights[i]!;
  }
  out.value = value; out.status = noLift ? STATUS_NO_LIFT : STATUS_VALID;
}

type ProjectedGrid = LambertConformalGrid | RotatedLatLonGrid;
const projectedGeometries = /* @__PURE__ */ new WeakMap<ProjectedGrid, { snapshot: ProjectedGrid; geometry: GridGeometry }>();

export function projectedGeometry(grid: Grid): GridGeometry | null {
  if (grid.kind === 'regular-latlon') return null;
  if (!isValidGridGeometry(grid)) throw new RangeError('Invalid grid geometry');
  const fields: readonly string[] = grid.kind === 'lambert-conformal' ? LAMBERT_GRID_FIELDS : ROTATED_GRID_FIELDS;
  const cached = projectedGeometries.get(grid);
  const current = grid as unknown as Record<string, unknown>;
  if (cached && fields.every(field => current[field] === (cached.snapshot as unknown as Record<string, unknown>)[field])) return cached.geometry;
  const snapshot = Object.fromEntries(fields.map(field => [field, current[field]])) as unknown as ProjectedGrid;
  const geometry = prepareGridGeometry(snapshot);
  projectedGeometries.set(grid, { snapshot, geometry });
  return geometry;
}

export function planSample(grid: Grid, lat: number, lon: number): SamplePlan | null {
  let geometry: GridGeometry | null;
  try { geometry = projectedGeometry(grid); } catch { return null; }
  return planPreparedSample(grid, geometry, lat, lon);
}

/** Sample a grid whose geometry the caller has already checked. */
export function planPreparedSample(grid: Grid, geometry: GridGeometry | null, lat: number, lon: number, scratch?: ReturnType<typeof sampleScratch>): SamplePlan | null {
  const located = locateSampleCell(grid, lat, lon, geometry, scratch?.location);
  if (!located) return null;
  const { column: x0, row: y0, fractionX: fx, fractionY: fy } = located;
  const plan = scratch?.plan ?? emptyPlan();
  const left = x0 % grid.width, right = fx ? (x0 + 1) % grid.width : left;
  const bottom = fy ? y0 + 1 : y0;
  let count = 0;
  for (let row = y0; row <= bottom; row++) for (let dx = 0; dx <= (fx ? 1 : 0); dx++) {
    const cell = scratch ? scratch.cells[count]! : contributor();
    cell.row = row; cell.column = dx ? right : left; cell.index = row * grid.width + cell.column;
    cell.weight = (row === y0 ? 1 - fy : fy) * (dx ? fx : 1 - fx);
    plan.contributors[count++] = cell;
  }
  if (plan.contributors.length !== count) plan.contributors.length = count;
  const first = y0 * grid.width + Math.min(left, right), last = bottom * grid.width + Math.max(left, right);
  plan.byteRange.offset = first * CELL_BYTES;
  plan.byteRange.length = (last - first + 1) * CELL_BYTES;
  return plan;
}

/** `sampleCells` reduces in one synchronous step, so samples of up to four cells share this buffer. */
const quadScratch = /* @__PURE__ */ reductionBuffer(4);

type CellPlan = { readonly contributors: readonly Contributor[] };

/** Resolve a layer against the default registry when no published descriptor is supplied. */
export function sampleCells(plan: CellPlan, cells: readonly Cell[], layer: LayerId | ReductionSpec, retainNoLiftValue = false): Sample {
  return sampleCellsWithSpec(plan, cells, reductionSpec(layer), retainNoLiftValue);
}

/** Sample with the build's reduction rules without bundling the default layer registry. */
export function sampleCellsWithSpec(plan: CellPlan, cells: readonly Cell[], spec: ReductionSpec, retainNoLiftValue = false): Sample {
  if (!plan.contributors.length || cells.length !== plan.contributors.length) throw new RangeError('cell count does not match sample plan');
  const scratch = cells.length <= 4 ? quadScratch : reductionBuffer(cells.length);
  for (let i = 0; i < cells.length; i++) {
    scratch.values[i] = typeof cells[i]!.value === 'number' ? cells[i]!.value : NaN;
    scratch.flags[i] = cells[i]!.flags;
    const contributor = plan.contributors[i]!;
    scratch.weights[i] = contributor.weight; scratch.rows[i] = contributor.row; scratch.columns[i] = contributor.column;
  }
  const result: Sample = { value: null, status: STATUS_OUTSIDE, support: 0, interpolated: false };
  reduceCells(scratch, cells.length, spec, result, retainNoLiftValue);
  return result;
}
