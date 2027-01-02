/** ALH1. Store the profile and contributor cells of each launch exactly as published. Reductions run in the same runtime as /samples. */
import { CELL_BYTES } from '@av/contracts/format';
import { nearestSampleCell } from '@av/contracts/geometry';
import { layerSurface, sampleStatusName, STATUS_OUTSIDE, type LayerId } from '@av/contracts/layers';
import { MAX_SAMPLE_POINTS, maxProfileFrames } from '@av/contracts/point-products';
import type { ForecastSurfaceV5, ManifestV5 } from '@av/contracts/publication';
import { planSample, publishedReduction, sampleCells, type Cell, type SamplePlan } from '@av/contracts/sample-reduction';
import { PROFILE_DERIVED_LAYERS, readProfileRecord } from './profile-pack.ts';

const HEAD = 4; // u8 count, PGE count, donor layers, place layers; then each layer's u8 index in the manifest
const POINT = 12; // i32 degrees × 1e5, u32 donor index
const QUAD = 4, PLAN = 1 + QUAD * 4; // u8 count (zero outside coverage), u32 contributor indices
const COLUMN = POINT + 2 * PLAN; // one plan per surface, native then fine
const planOffset = (surface: 'native' | 'fine') => surface === 'native' ? POINT : POINT + PLAN;

/** One native column, scalar cells at its centre, then up to four cells per layer sampled at the launch. */
export function launchHourLayout(manifest: ManifestV5, cell: readonly LayerId[], place: readonly LayerId[]) {
  const native = manifest.surfaces.find(surface => surface.kind === 'native'), profile = native?.profiles;
  const fine = manifest.surfaces.find(surface => surface.kind === 'fine');
  if (!profile || !fine || !cell.length || !place.length || cell.some(layer => !native.layers.includes(layer))
    || PROFILE_DERIVED_LAYERS.some(layer => native.layers.includes(layer) && !cell.includes(layer))) throw new RangeError('Invalid launch profile selection');
  const layers = [...cell, ...place], start = COLUMN + profile.recordBytes, samples = start + cell.length * CELL_BYTES;
  const max = Math.min(MAX_SAMPLE_POINTS, maxProfileFrames(profile.levelCount, layers.length));
  const indices = layers.map(layer => manifest.layers.indexOf(layer));
  if (indices.includes(-1)) throw new RangeError('Unknown launch layer');
  return { size: samples + place.length * QUAD * CELL_BYTES, max, cell, place, start, samples, indices, native, fine };
}
type Layout = ReturnType<typeof launchHourLayout>;

/** The writer fills all scalar columns before the profiles arrive. Keep one slab per frame. */
export function launchHourRows(layout: Layout, count: number) {
  const { size, start, cell, place, indices, samples } = layout, rows = new Uint8Array(size * count), view = new DataView(rows.buffer);
  const written = new Uint8Array(count);
  const put = (offset: number, { value, flags }: Cell) => {
    view.setFloat32(offset, value, true);
    view.setUint8(offset + 4, flags);
  };
  return {
    donor(row: number, layer: number, value: Cell) {
      put(row * size + start + layer * CELL_BYTES, value);
      written[row]!++;
    },
    sample(row: number, layer: number, plan: SamplePlan | null, cells: readonly Cell[] | undefined) {
      const at = row * size, index = at + planOffset(layerSurface(place[layer]!));
      if (plan) {
        if (!cells || cells.length !== plan.contributors.length || cells.length > QUAD) throw new RangeError('Incomplete launch sample');
        view.setUint8(index, cells.length);
        for (let i = 0; i < cells.length; i++) {
          view.setUint32(index + 1 + i * 4, plan.contributors[i]!.index, true);
          put(at + samples + (layer * QUAD + i) * CELL_BYTES, cells[i]!);
        }
      }
      written[row]!++;
    },
    column(row: number, { latE5, lonE5 }: { latE5: number; lonE5: number }, donor: number, record: Uint8Array) {
      const at = row * size;
      if (record.length !== start - COLUMN) throw new RangeError('Launch column width mismatch');
      view.setInt32(at, latE5, true);
      view.setInt32(at + 4, lonE5, true);
      view.setUint32(at + 8, donor, true);
      rows.set(record, at + COLUMN);
      written[row]!++;
    },
    tile(from: number, to: number, pge: number): Uint8Array {
      if (to - from > layout.max || to > count || written.subarray(from, to).some(n => n !== indices.length + 1))
        throw new RangeError('Incomplete launch hour');
      const out = new Uint8Array(HEAD + indices.length + (to - from) * size);
      out.set([to - from, pge, cell.length, place.length, ...indices]);
      out.set(rows.subarray(from * size, to * size), HEAD + indices.length);
      return out;
    }
  };
}

/** One verified tile, at most one point-response budget. A different donor or interpolation neighbourhood goes back to the point routes. */
export function readLaunchHour(manifest: ManifestV5, bytes: Uint8Array) {
  const count = bytes[0]!, pge = bytes[1]!, split = bytes[2]!, total = split + bytes[3]!;
  const layers = Array.from(bytes.subarray(HEAD, HEAD + total), index => manifest.layers[index]!);
  const { size, max, cell, place, start, samples, native, fine } = launchHourLayout(manifest, layers.slice(0, split), layers.slice(split));
  if (!count || count > max || pge > count || bytes.length !== HEAD + total + size * count) throw new RangeError('Invalid launch hour');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sample = (layer: LayerId, offset: number, surface: ForecastSurfaceV5, plan: Pick<SamplePlan, 'contributors'> | null) => {
    const cells = plan?.contributors.map((_, i) => {
      const at = offset + i * CELL_BYTES;
      return { value: view.getFloat32(at, true), flags: view.getUint8(at + 4) };
    });
    const value = plan && cells ? sampleCells(plan, cells, publishedReduction(layer, manifest.descriptors.layers[layer]!))
      : { value: null, status: STATUS_OUTSIDE, support: 0, interpolated: false };
    return [layer, { ...value, status: sampleStatusName(value.status, layer), surfaceId: surface.id }] as const;
  };
  return { pge, rows: Array.from({ length: count }, (_, i) => {
    const at = HEAD + total + i * size;
    const lat = view.getInt32(at, true) / 1e5, lon = view.getInt32(at + 4, true) / 1e5;
    const nearest = nearestSampleCell(native.grid, lat, lon), index = view.getUint32(at + 8, true);
    if (!nearest || nearest.row * native.grid.width + nearest.column !== index) return null;
    const donor = { contributors: [{ ...nearest, index, weight: 1 }] };
    const planFor = (surface: ForecastSurfaceV5) => {
      const base = at + planOffset(surface.kind), length = view.getUint8(base);
      if (!length) return null;
      const plan = planSample(surface.grid, lat, lon);
      if (plan?.contributors.length !== length || plan.contributors.some((cell, i) => cell.index !== view.getUint32(base + 1 + i * 4, true))) return undefined;
      return plan;
    };
    const model = planFor(native), lift = planFor(fine);
    if (model === undefined || lift === undefined) return null;
    return {
      lat, lon, profile: readProfileRecord(bytes.subarray(at + COLUMN, at + start)),
      cell: Object.fromEntries(cell.map((layer, k) => sample(layer, at + start + k * CELL_BYTES, native, donor))),
      place: Object.fromEntries(place.map((layer, k) => {
        const surface = layerSurface(layer) === 'native' ? native : fine;
        return sample(layer, at + samples + k * QUAD * CELL_BYTES, surface, surface === native ? model : lift);
      }))
    };
  }) };
}
