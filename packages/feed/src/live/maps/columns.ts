/** Requests for the columns of the model at the places of marks. Places in the same cell of the model share one. */
import type { ApiClient } from '@av/client';
import type { LatLon } from '@av/pilot';
import type { Reading } from '../../reading.ts';
import { cellAt, cellOf, centreOf, keyOf, nativeGrid } from '../cells.ts';
import type { RequestCache } from '../requests.ts';
import type { LiveRun, Runs } from '../runs/index.ts';
import { createSheets } from '../sheets.ts';
import { columnFrom, columnLayers, GROUND_LAYERS, groundIn, type Column } from './column.ts';
import type { MapFrame } from './source.ts';

/** After this time the marks are shown without an answer that has not come, ms. */
const LATE_MS = 4000;

interface ColumnsAt {
  /** Undefined while loading, null if there is none. */
  readonly at: (place: LatLon) => Column | null | undefined;
  /** The state of missing columns. */
  readonly lack: Reading<never> | null;
}
interface Sources {
  readonly api: Pick<ApiClient, 'samples'>;
  readonly requests: RequestCache;
  readonly leaveOut: Runs['leaveOut'];
}
export function createColumns(sources: Sources) {
  /** Known grounds by model and cell. They are the same in every hour and run. */
  const grounds = new Map<string, number>();
  const groundKey = ({ build }: LiveRun, cell: string): string => `${build.manifest.model}|${cell}`;
  const read = createSheets<Column>({
    ...{ ...sources, kind: 'columns', lateMs: LATE_MS },
    layersFor(run, cells) {
      const { layers } = run.build.manifest;
      const isKnown = cells.every(cell => grounds.has(groundKey(run, cell)));
      const more = isKnown ? [] : GROUND_LAYERS.filter(layer => layers.includes(layer));
      return [...columnLayers(run.build), ...more];
    },
    make(samples, run, cell) {
      const key = groundKey(run, cell);
      const ground = grounds.get(key) ?? groundIn(samples.now);
      if (ground !== null) grounds.set(key, ground);
      return columnFrom(samples, run.build, ground);
    }
  });
  /** `reader` is what the places are for. Without an answer the marks are shown with a dashed edge. */
  return ({ run, moment }: MapFrame, places: readonly LatLon[], reader: string): ColumnsAt => {
    const grid = nativeGrid(run.build);
    /* the phone does not have them, and the server does not answer */
    if (!grid || !columnLayers(run.build).length || run.isStored) return { at: () => null, lack: null };
    const cells = new Map<string, LatLon>();
    for (const place of places) {
      const cell = cellAt(grid, place);
      if (cell) cells.set(keyOf(cell), centreOf(grid, cell));
    }
    const { at, lack } = read({ run, moment, places: cells, reader });
    return {
      at(place) {
        const cell = cellOf(run.build, place);
        return cell === null ? null : at(cell);
      },
      lack
    };
  };
}
export type Columns = ReturnType<typeof createColumns>;
