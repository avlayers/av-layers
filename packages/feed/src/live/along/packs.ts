/** Surface weather of every grid cell along a route, from the API's route packs: 16 × 16 cells of the finest grid over one day. */
import type { ApiClient, PinnedBuild, PointFrame } from '@av/client';
import { gridSpacingM, type Grid } from '@av/contracts/geometry';
import {
  sampleStatusName,
  STATUS_MASK,
  SUPPORT_CLOUD_CAPPED,
  SUPPORT_MASK,
  SUPPORT_OVERDEVELOPED
} from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import {
  ROUTE_NATIVE_LAYERS,
  ROUTE_PACK_NULL,
  ROUTE_PACK_SIDE,
  routePackDays,
  routePackSurface,
  type RoutePack
} from '@av/contracts/route-pack';
import { distance, latLon, type LatLon, type Pos } from '@av/pilot';
import { lackOf, valueOf, worstLack, type Reading } from '../../reading.ts';
import type { Frames } from '../air.ts';
import type { Asks } from '../asks.ts';
import { cellAt, nativeGrid, type Cell } from '../cells.ts';
import { momentIn } from '../frames.ts';
import { createOnce } from '../once.ts';

type Block = readonly [column: number, row: number];
const blockOf = ({ column, row }: Cell): Block => [
  Math.floor(column / ROUTE_PACK_SIDE),
  Math.floor(row / ROUTE_PACK_SIDE)
];
const keyOf = ([column, row]: Block, day: number): string => `${column},${row}|${day}`;

/** Position of a frame in the packs of its day. */
interface Slot {
  readonly day: number;
  readonly frame: number;
}
/** The grid of a run's packs and the slot of each frame. */
interface Layout {
  readonly grid: Grid;
  readonly isNative: boolean;
  readonly slots: ReadonlyMap<string, Slot>;
}
const layouts = new WeakMap<PinnedBuild, Layout | null>();
function layoutOf(build: PinnedBuild): Layout | null {
  const held = layouts.get(build);
  if (held !== undefined) return held;
  const surface = routePackSurface(build.manifest.surfaces);
  const frames = renderedFrames(build.manifest);
  const slots = new Map<string, Slot>();
  if (surface)
    for (const [day, [first, count]] of routePackDays(frames, surface.grid).entries())
      for (let frame = 0; frame < count; frame++) slots.set(frames[first + frame]!.id, { day, frame });
  const layout = surface ? { grid: surface.grid, isNative: surface.kind === 'native', slots } : null;
  layouts.set(build, layout);
  return layout;
}

/** Blocks under a line, sampled at half a cell. */
function blocksUnder(points: readonly Pos[], grid: Grid): readonly Block[] {
  const blocks = new Map<string, Block>();
  const step = gridSpacingM(grid) / 2;
  for (const [i, to] of points.entries()) {
    const from = points[Math.max(0, i - 1)]!;
    const count = Math.max(1, Math.ceil(distance(from, to) / step));
    for (let n = 1; n <= count; n++) {
      const share = n / count;
      const cell = cellAt(grid, latLon([from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share]));
      if (cell) blocks.set(keyOf(blockOf(cell), 0), blockOf(cell));
    }
  }
  return [...blocks.values()];
}

type Layers = PointFrame['layers'];
/** Values of one cell in one frame. `cells` is the number of cells per frame, `cell` the index of this one. */
function layersOf(
  part: Pick<RoutePack, 'layers' | 'scales' | 'values' | 'flags'>,
  { cells, cell, frames, frame }: { cells: number; cell: number; frames: number; frame: number }
): Layers {
  return Object.fromEntries(
    part.layers.map((layer, l) => {
      const i = (l * frames + frame) * cells + cell;
      const raw = part.values[i]!;
      const flags = part.flags[i]!;
      return [
        layer,
        {
          status: sampleStatusName(flags & STATUS_MASK, layer),
          value: raw === ROUTE_PACK_NULL ? null : raw / part.scales[l]!,
          support: flags & SUPPORT_MASK,
          interpolated: false,
          surfaceId: ''
        }
      ];
    })
  );
}
/** Categories resampled to the fine grid, as version 1 packs have them, cannot be read as a hazard check. */
const withoutCategories = (layers: Layers): Layers =>
  Object.fromEntries(Object.entries(layers).filter(([id]) => !(ROUTE_NATIVE_LAYERS as readonly string[]).includes(id)));

/** One cell of a pack as a point frame without a profile. */
function frameIn(pack: RoutePack, { isNative }: Layout, at: { cell: Cell; native: number; frame: number }): PointFrame {
  const { cell, native, frame } = at;
  const frames = pack.frames.length;
  const index = (cell.row % ROUTE_PACK_SIDE) * pack.columns + (cell.column % ROUTE_PACK_SIDE);
  const own = layersOf(pack, { cells: pack.columns * pack.rows, cell: index, frames, frame });
  const donor = pack.native?.cells.indexOf(native) ?? -1;
  const categories =
    donor < 0 ? {} : layersOf(pack.native!, { cells: pack.native!.cells.length, cell: donor, frames, frame });
  const layers = isNative ? own : { ...withoutCategories(own), ...categories };
  const support = (layers['thermal-velocity']?.support ?? 0) | (layers['thermal-top-msl']?.support ?? 0);
  return {
    id: pack.frames[frame]!,
    layers,
    derived: {
      overdeveloped: (support & SUPPORT_OVERDEVELOPED) !== 0,
      cloudCapped: (support & SUPPORT_CLOUD_CAPPED) !== 0,
      cuPotentialM: null,
      effectiveCloudLimitM: null,
      mixedLayerLclM: null
    }
  } as unknown as PointFrame;
}

type Answers = ReadonlyMap<string, Reading<RoutePack>>;
/** Days of the packs that hold the frames for some moments. */
const daysWith = (build: PinnedBuild, { slots }: Layout, moments: readonly number[]): ReadonlySet<number> =>
  new Set(
    moments
      .flatMap(ms => momentIn(build, ms) ?? [])
      .flatMap(({ now, next }) => [now, next])
      .flatMap(({ id }) => slots.get(id)?.day ?? [])
  );
function readerOf(build: PinnedBuild, layout: Layout, packs: Answers): Cells['at'] {
  const native = nativeGrid(build);
  return (place, ms) => {
    const moment = momentIn(build, ms);
    const cell = cellAt(layout.grid, place);
    if (!moment || !cell) return null;
    const donor = native ? cellAt(native, place) : null;
    const index = donor ? donor.row * native!.width + donor.column : -1;
    const frameOf = (id: string): PointFrame | null => {
      const slot = layout.slots.get(id);
      const pack = slot && packs.get(keyOf(blockOf(cell), slot.day));
      const value = pack ? valueOf(pack) : null;
      return value && frameIn(value, layout, { cell, native: index, frame: slot!.frame });
    };
    const now = frameOf(moment.now.id);
    const next = moment.next.id === moment.now.id ? now : frameOf(moment.next.id);
    return now && next && { now, next };
  };
}

export interface Cells {
  /** What is missing of the packs. */
  readonly lack: Reading<never> | null;
  /** The same objects until another pack arrives. */
  readonly answers: readonly Reading<RoutePack>[];
  /** The frames for a moment at a place, or null without a pack. */
  at(place: LatLon, ms: number): Frames | null;
}
const NO_CELLS: Cells = { lack: null, answers: [], at: () => null };
/** Packs kept, and requests at a time. */
const MOST_PACKS = 48;
const AT_ONCE = 4;
export function createPacks(api: Pick<ApiClient, 'routePack'>, asks: Asks) {
  const once = createOnce();
  /** Requests the packs under a line for the days of some moments. */
  return (build: PinnedBuild, points: readonly Pos[], moments: readonly number[], again: () => unknown): Cells => {
    const layout = layoutOf(build);
    if (!layout) return NO_CELLS;
    const blocks = once(points, layout, () => blocksUnder(points, layout.grid));
    const packs = new Map<string, Reading<RoutePack>>();
    for (const day of daysWith(build, layout, moments))
      for (const block of blocks) {
        const key = keyOf(block, day);
        const load = (signal: AbortSignal) => api.routePack(build, block, day, signal);
        const options = { most: MOST_PACKS, atOnce: AT_ONCE, again };
        packs.set(key, asks.ask('route-pack', `${build.manifest.buildId}|${key}`, load, options));
      }
    const answers = [...packs.values()];
    return { lack: worstLack(answers.map(lackOf)), answers, at: readerOf(build, layout, packs) };
  };
}
export type Packs = ReturnType<typeof createPacks>;
