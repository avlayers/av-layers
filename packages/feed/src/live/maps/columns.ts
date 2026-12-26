/** Requests for the columns of the model at the places of marks. Places in the same cell of the model share one. */
import type { ApiClient, FrameSample } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import type { LatLon } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { lackOf, type Reading } from '../../reading.ts';
import { cellAt, centreOf, keyOf, nativeGrid, type Cell } from '../cells.ts';
import type { Pair } from '../frames.ts';
import type { RequestCache } from '../requests.ts';
import type { LiveRun, Runs } from '../runs/index.ts';
import { isExcluded } from '../runs/reach.ts';
import { columnFrom, columnLayers, GROUND_LAYERS, groundIn, type Column } from './column.ts';
import type { MapFrame } from './source.ts';

/** Greatest number of cached hours, and delay before a request while the time is dragged, ms. */
const MAX = 30;
const DELAY_MS = 90;
/** After this time the marks are shown without an answer that has not come, ms. */
const LATE_MS = 4000;

interface ColumnsAt {
  /** Undefined while loading, null if there is none. */
  readonly of: (place: LatLon) => Column | null | undefined;
  /** A new object whenever columns are added. */
  readonly since: object;
  /** The state of missing columns. */
  readonly lack: Reading<never> | null;
}
/** By cell of the model. */
type Cells = Map<string, Column | null>;
/** The columns of one hour of a run. */
interface HourColumns {
  /** Changes when the entry was removed from the cache, so its data are requested again. */
  readonly id: number;
  readonly cells: Cells;
  since: object;
}
interface Wanted {
  readonly frame: MapFrame;
  readonly grid: Grid;
  readonly layers: readonly LayerId[];
  readonly cells: readonly (readonly [key: string, cell: Cell])[];
}
function pairOf(frames: readonly FrameSample[], { moment: { now, next } }: MapFrame): Pair<FrameSample> | null {
  const [a, b] = [now, next].map(({ id }) => frames.find(frame => frame.id === id));
  return a && b ? { now: a, next: b } : null;
}

export function createColumns(api: Pick<ApiClient, 'samples'>, requests: RequestCache, leaveOut: Runs['leaveOut']) {
  const sheets = new Cache<string, HourColumns>(MAX);
  let made = 0;
  const sheetOf = (about: string): HourColumns => sheets.of(about, () => ({ id: ++made, cells: new Map(), since: {} }));
  /** Known grounds by model and cell. They are the same in every hour and run. */
  const grounds = new Map<string, number>();
  const groundKey = ({ build }: LiveRun, cell: string): string => `${build.manifest.model}|${cell}`;

  const loadPart = async ({ frame, grid, layers, cells }: Wanted, signal: AbortSignal): Promise<Cells> => {
    const { run, moment } = frame;
    const points = cells.map(([, cell]) => centreOf(grid, cell));
    const frames = [...new Set([moment.now.id, moment.next.id])];
    const answer = await api.samples(run.build, { points, frames, layers, signal });
    const found: Cells = new Map();
    for (const { index, sample } of answer.points) {
      const [cell] = cells[index]!;
      if (isExcluded(sample.frames)) leaveOut(run, points[index]!);
      const pair = pairOf(sample.frames, frame);
      const key = groundKey(run, cell);
      const ground = grounds.get(key) ?? (pair && groundIn(pair.now));
      if (ground !== null) grounds.set(key, ground);
      found.set(cell, pair && columnFrom(pair, run.build, ground));
    }
    return found;
  };
  /** In as many requests as the server needs. */
  const load = async (wanted: Wanted, signal: AbortSignal): Promise<Cells> => {
    const { frame, cells } = wanted;
    const { run, moment } = frame;
    const { layers: served, descriptors } = run.build.manifest;
    const isKnown = cells.every(([key]) => grounds.has(groundKey(run, key)));
    const more = isKnown ? [] : GROUND_LAYERS.filter(layer => served.includes(layer));
    const layers = [...wanted.layers, ...more];
    const values = layers.length * (moment.now.id === moment.next.id ? 1 : 2);
    const size = Math.min(MAX_SAMPLE_POINTS, Math.max(1, Math.floor(descriptors.maxSampleValues / values)));
    const parts = Array.from({ length: Math.ceil(cells.length / size) }, (_, i) =>
      loadPart({ ...wanted, layers, cells: cells.slice(i * size, (i + 1) * size) }, signal)
    );
    return new Map((await Promise.all(parts)).flatMap(part => [...part]));
  };

  /** `area` is the part of the map that the places are in. */
  return (frame: MapFrame, places: readonly LatLon[], area: string): ColumnsAt => {
    const { build, isStored } = frame.run;
    const grid = nativeGrid(build);
    const layers = columnLayers(build);
    /* the phone does not have them, and the server does not answer */
    if (!grid || !layers.length || isStored) return { of: () => null, since: build, lack: null };
    const sheet = sheetOf(frame.name);
    const of: ColumnsAt['of'] = place => {
      const cell = cellAt(grid, place);
      return cell && sheet.cells.get(keyOf(cell));
    };
    const open = new Map<string, Cell>();
    for (const place of places) {
      const cell = cellAt(grid, place);
      if (cell && !sheet.cells.has(keyOf(cell))) open.set(keyOf(cell), cell);
    }
    if (!open.size) return { of, since: sheet.since, lack: null };
    const answer = requests.read<'late' | 'complete'>(
      'columns',
      `${frame.name}|${sheet.id}|${[...open.keys()].join(' ')}`,
      async (signal, publish) => {
        const late = setTimeout(() => publish('late'), LATE_MS);
        try {
          const loaded = await load({ frame, grid, layers, cells: [...open] }, signal);
          for (const [key, column] of loaded) sheet.cells.set(key, column);
        } finally {
          clearTimeout(late);
        }
        sheet.since = {};
        return 'complete';
      },
      { max: MAX, wait: { ms: DELAY_MS, for: area } }
    );
    const lack = lackOf(answer);
    /* without an answer the marks are shown with a dashed edge */
    if (answer.state !== 'loading') return { of: place => of(place) ?? null, since: answer, lack };
    return { of, since: sheet.since, lack };
  };
}
export type Columns = ReturnType<typeof createColumns>;
