/** The forecast over a view at one hour: colours, winds, lines, and the hour at every launch of the map. */
import type { XcDay } from '@av/contracts/xc-day';
import type { AreaWind, Box, LatLon } from '@av/pilot';
import type { Choice, Field, FieldId, LineId, Lines, WindField, WindHeight } from '../../feed.ts';
import { blank, LOADING, type Reading } from '../../reading.ts';
import { createColumns } from './columns.ts';
import { fieldAt } from './fields.ts';
import { createHours } from './hours.ts';
import { linesAt } from './lines.ts';
import { ridgeAt } from './ridge/index.ts';
import { createSlopes } from './ridge/slopes.ts';
import { createMapSource, type MapSourceOptions } from './source.ts';
import { windAtHeight, windsOver } from './winds.ts';

interface MapOptions extends MapSourceOptions {
  /** Loads files that never change. */
  readonly fetchFile: typeof fetch;
}
const NEVER_LOAD = () => Promise.resolve(blank('failed'));
export function createMaps({ fetchFile, ...options }: MapOptions) {
  const maps = createMapSource(options);
  const { api, requests, runs, source } = options;
  const slopesOver = createSlopes({ requests, base: source.baseUrl, fetchImpl: fetchFile });
  return {
    frameAt: (place: LatLon, ms: number, choice: Choice) => maps.frameAt(place, ms, choice),
    field: (id: FieldId, ms: number, box: Box, choice: Choice, step: number, immediate = false): Reading<Field> =>
      id === 'ridge'
        ? ridgeAt(maps, slopesOver, ms, box, choice)
        : fieldAt(maps, id, ms, { box, step }, choice, immediate),
    wind: (
      height: WindHeight,
      ms: number,
      box: Box,
      choice: Choice,
      step: number,
      immediate = false
    ): Reading<WindField> => windAtHeight(maps, height, ms, { box, step }, choice, immediate),
    winds: (ms: number, box: Box, choice: Choice): Reading<AreaWind> => windsOver(maps, ms, box, choice),
    lines: (id: LineId, ms: number, box: Box, choice: Choice): Reading<Lines> => linesAt(maps, id, ms, box, choice),
    /** Must be called inside `requests.peek(...)` so it never starts a fetch or loads the lazy XC chunk. */
    xcLack(ms: number, box: Box, choice: Choice, day?: XcDay): Reading<unknown> {
      const seen = day ? maps.dayViewAt(box, ms, choice, day) : maps.viewAt(box, ms, choice);
      if (seen.state !== 'ready') return seen;
      const { isStored, build } = seen.value.frame.run;
      const id = build.manifest.buildId;
      return isStored ? (requests.known('xc-overview', id) ?? LOADING) : requests.read('xc-overview', id, NEVER_LOAD);
    },
    hours: createHours(maps, createColumns({ api, requests, leaveOut: runs.leaveOut })),
    dispose: () => maps.dispose()
  };
}
export type Maps = ReturnType<typeof createMaps>;
