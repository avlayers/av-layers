/** The days of a run at one place, each loaded by itself. */
import type { ApiClient, PointFrame } from '@av/client';
import type { LatLon } from '@av/pilot';
import type { Reading } from '../reading.ts';
import type { FrameRange } from './frames.ts';
import { atPlace, loadCell, loadPlace } from './point.ts';
import type { RequestCache } from './requests.ts';
import type { Runs } from './runs/index.ts';
import { isExcluded } from './runs/reach.ts';
import type { LiveRun } from './runs/run.ts';

/** Frames by their id. */
export type DayFrames = ReadonlyMap<string, PointFrame>;
/** Greatest number of cached days. The time bar has seven days of a place. */
export const MAX_DAYS = 300;
/** Simultaneous days, so that the open one does not share the connection with all others. */
const AT_ONCE = 4;
/** Frames in a request, at most. The server reads the files of this many at once, and needs longer for more. */
const FRAMES = 8;
const inParts = (ids: readonly string[]): readonly (readonly string[])[] =>
  Array.from({ length: Math.ceil(ids.length / FRAMES) }, (_, i) => ids.slice(i * FRAMES, (i + 1) * FRAMES));

/** Point requests use just the needed hours. A resident tile can also serve the rest of the local day. */
export interface DayPlan {
  readonly ids: readonly string[];
  readonly range: FrameRange;
}

/** `repeat` reads the same place from the newest run. */
export const createDays =
  (api: Pick<ApiClient, 'profile' | 'sample'>, requests: RequestCache, leaveOut: Runs['leaveOut']) =>
  (run: LiveRun, { lat, lon }: LatLon, { ids }: DayPlan, repeat: () => unknown): Reading<DayFrames> =>
    requests.read<DayFrames>(
      'day',
      `${run.build.manifest.buildId}|${lat},${lon}|${ids[0]}|${ids.at(-1)}`,
      async signal => {
        const asked = inParts(ids).map(frames => ({ lat, lon, frames, signal }));
        const [cells, places] = await Promise.all([
          Promise.all(asked.map(part => loadCell(api, run.build, part))),
          Promise.all(asked.map(part => loadPlace(api, run.build, part)))
        ]);
        const frames = cells.flat();
        if (isExcluded(frames)) leaveOut(run, { lat, lon });
        const own = new Map(places.flat().map(frame => [frame.id, frame]));
        return new Map(
          frames.map(cell => {
            const place = own.get(cell.id);
            return [cell.id, place ? atPlace(cell, place) : cell];
          })
        );
      },
      { max: MAX_DAYS, atOnce: AT_ONCE, repeat }
    );
export type DayOf = ReturnType<typeof createDays>;
