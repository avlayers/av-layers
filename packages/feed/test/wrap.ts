/** GFS longitude-wrap route pack fixtures for comparing feed, client, and contract donor selection. */
import { expect } from 'vitest';
import { routeSampleValues, type routePackValues, type PinnedBuild, type PointFrame } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import {
  LAYERS,
  STATUS_UNAVAILABLE,
  STATUS_VALID,
  SUPPORT_CUMULUS,
  SUPPORT_OVERDEVELOPED,
  type LayerId
} from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import {
  ROUTE_LAYERS,
  ROUTE_NATIVE_LAYERS,
  ROUTE_PACK_NULL,
  ROUTE_PACK_SIDE,
  routePackCells,
  routePackDays,
  type RoutePack
} from '@av/contracts/route-pack';
import { planSample, publishedReduction, sampleCells } from '@av/contracts/sample-reduction';
import type { LatLon } from '@av/pilot';
import { STAR_FLAG_STORM, STAR_FLAG_WET, starReasonCode } from '@av/soaring';
import { buildOf, CYCLE, firstHours } from './served.ts';

export const GFS_WRAP_GRID: Grid = {
  ...{ kind: 'regular-latlon', lon0: -180, lat0: 90, dx: 0.25, dy: -0.25, width: 1440, height: 721 },
  ...{ earthRadiusM: 6_371_229, wrapLongitude: true }
};

type WrapDonor = Partial<Record<LayerId, number | null>> & { readonly velFlag?: number };

const reason = (flags: number): number =>
  starReasonCode({ status: 'valid', stars: 3, factor: 'climb', flags, checks: 0 })!;
const DEFAULT_VALUES: Partial<Record<LayerId, number>> = {
  'usable-lift-msl': 2800,
  'usable-lift-agl': 1800,
  'thermal-velocity': 1.8,
  'thermal-top-msl': 2900,
  'surface-lcl-msl': 3200,
  'star-rating': 3,
  'star-rating-reason': reason(0)
};
const SCALES = ROUTE_LAYERS.map(layer => ((ROUTE_NATIVE_LAYERS as readonly string[]).includes(layer) ? 1 : 10));

export const COL_1439_DONOR: WrapDonor = {
  ...{ 'usable-lift-msl': 2400, 'usable-lift-agl': 1600, 'thermal-velocity': 1.6, 'precip-rate': 0 },
  ...{ 'star-rating': 4, 'star-rating-reason': reason(0), 'storm-level': 0 }
};
export const COL_0_DONOR: WrapDonor = {
  ...{ 'usable-lift-msl': 3000, 'usable-lift-agl': 2000, 'thermal-velocity': 2.4, 'precip-rate': 0.4 },
  ...{ 'star-rating': 1, 'star-rating-reason': reason(STAR_FLAG_STORM | STAR_FLAG_WET), 'storm-level': 2 },
  velFlag: STATUS_VALID | SUPPORT_OVERDEVELOPED | SUPPORT_CUMULUS
};
export const MISSING_WRAP_DONOR: WrapDonor = {
  ...COL_1439_DONOR,
  'star-rating': null,
  'star-rating-reason': null,
  'storm-level': null
};

const entryOf = (donor: WrapDonor, layer: LayerId) => {
  const value = layer in donor ? (donor[layer] ?? null) : (DEFAULT_VALUES[layer] ?? 0);
  if (layer === 'thermal-velocity' && donor.velFlag) return { value, flag: donor.velFlag };
  return { value, flag: value === null ? STATUS_UNAVAILABLE : STATUS_VALID };
};

export function wrapBuild(id: string, fineGrid?: Grid): PinnedBuild {
  const base = buildOf({ model: 'gfs', id, cycle: CYCLE, hours: firstHours(24), grid: GFS_WRAP_GRID });
  const { surfaces: existing, layers: names, descriptors } = base.manifest;
  const surfaces = fineGrid ? [...existing, { kind: 'fine', grid: fineGrid, layers: names }] : existing;
  const layers = { ...LAYERS, 'star-rating': { ...LAYERS['star-rating'], methodId: 'native-star-rating-v19' } };
  return {
    ...base,
    manifest: { ...base.manifest, surfaces, descriptors: { ...descriptors, layers } }
  } as unknown as PinnedBuild;
}

function fillGrid(
  layers: readonly LayerId[],
  scales: readonly number[],
  frames: number,
  cells: number,
  at: (layer: LayerId, index: number) => { readonly value: number | null; readonly flag: number }
) {
  const values = new Int16Array(layers.length * frames * cells);
  const flags = new Uint8Array(values.length);
  for (let i = 0; i < cells; i++)
    for (const [l, layer] of layers.entries()) {
      const { value, flag } = at(layer, i);
      const raw = value === null ? ROUTE_PACK_NULL : Math.round(value * scales[l]!);
      for (let f = 0; f < frames; f++) {
        values[(l * frames + f) * cells + i] = raw;
        flags[(l * frames + f) * cells + i] = flag;
      }
    }
  return { values, flags };
}

const framesOfDay = (build: PinnedBuild, grid: Grid, day: number) => {
  const all = renderedFrames(build.manifest);
  const [first, count] = routePackDays(all, grid)[day]!;
  return all.slice(first, first + count).map(({ id }) => id);
};

export function nativeWrapPack(
  build: PinnedBuild,
  block: readonly [number, number],
  day: number,
  donorFor: (column: number) => WrapDonor
): RoutePack {
  const frames = framesOfDay(build, GFS_WRAP_GRID, day);
  const [columns, rows] = routePackCells(GFS_WRAP_GRID, block);
  const data = fillGrid(ROUTE_LAYERS, SCALES, frames.length, columns * rows, (layer, i) =>
    entryOf(donorFor(block[0] * ROUTE_PACK_SIDE + (i % columns)), layer)
  );
  return {
    ...{ version: 2, buildId: build.manifest.buildId, block, columns, rows, frames },
    ...{ layers: ROUTE_LAYERS, scales: SCALES, ...data }
  };
}

export function fineWrapPack(build: PinnedBuild, fineGrid: Grid, nativeCells: readonly number[]): RoutePack {
  const frames = framesOfDay(build, fineGrid, 0);
  const fineData = fillGrid(ROUTE_LAYERS, SCALES, frames.length, 256, (layer, i) => {
    const col = i % 16;
    if (layer === 'usable-lift-msl') return { value: 2000 + col * 100, flag: STATUS_VALID };
    if (layer === 'thermal-velocity') return { value: 1 + col * 0.2, flag: STATUS_VALID };
    return { value: DEFAULT_VALUES[layer] ?? 0, flag: STATUS_VALID };
  });
  const nativeScales = ROUTE_NATIVE_LAYERS.map(() => 1);
  const nativeData = fillGrid(ROUTE_NATIVE_LAYERS, nativeScales, frames.length, nativeCells.length, (layer, c) =>
    entryOf(nativeCells[c]! % GFS_WRAP_GRID.width === 0 ? COL_0_DONOR : COL_1439_DONOR, layer)
  );
  return {
    ...{ version: 2, buildId: build.manifest.buildId, block: [0, 0] as const, columns: 16, rows: 16, frames },
    ...{ layers: ROUTE_LAYERS, scales: SCALES, ...fineData },
    native: { cells: nativeCells, layers: ROUTE_NATIVE_LAYERS, scales: nativeScales, ...nativeData }
  };
}

export function contractWrapSample(
  build: PinnedBuild,
  layer: LayerId,
  place: LatLon,
  donorFor: (column: number) => WrapDonor
) {
  const plan = planSample(GFS_WRAP_GRID, place.lat, place.lon)!;
  const cells = plan.contributors.map(({ column }) => {
    const { value, flag } = entryOf(donorFor(column), layer);
    return { value: value ?? Number.NaN, flags: flag };
  });
  return sampleCells(plan, cells, publishedReduction(layer, build.manifest.descriptors.layers[layer]));
}

export function expectWrapAgreement(
  build: PinnedBuild,
  frame: PointFrame,
  client: ReturnType<typeof routePackValues>,
  point: LatLon,
  donorFor: (column: number) => WrapDonor
) {
  const feed = routeSampleValues(frame, build);
  expect(frame.layers['star-rating']?.value ?? null).toBe(
    contractWrapSample(build, 'star-rating', point, donorFor).value
  );
  expect(frame.layers['storm-level']?.value ?? null).toBe(
    contractWrapSample(build, 'storm-level', point, donorFor).value
  );
  expect([feed.hazard, feed.advisories, Boolean(feed.hazardChecksIncomplete)]).toEqual([
    client!.hazard,
    client!.advisories,
    Boolean(client!.hazardChecksIncomplete)
  ]);
  return feed;
}
