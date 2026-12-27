/** The days of a run at one place, each loaded by itself. */
import type { ApiClient, PointFrame } from '@av/client';
import type { LatLon } from '@av/pilot';
import type { Reading } from '../reading.ts';
import { atPlace, loadCell, loadPlace } from './point.ts';
import type { RequestCache } from './requests.ts';
import type { Runs } from './runs/index.ts';
import { isExcluded } from './runs/reach.ts';
import type { LiveRun } from './runs/run.ts';

/** Frames by their id. */
export type DayFrames = ReadonlyMap<string, PointFrame>;
/** Greatest number of cached days. The time bar has seven days of a place. */
export const MAX_DAYS = 300;
/** Simultaneous days. Each has two requests, and the client sends 24 at once. */
const AT_ONCE = 8;

/** `ids` are the frames of the day, in their order. `repeat` reads the same place from the newest run. */
export const createDays =
  (api: Pick<ApiClient, 'profile' | 'sample'>, requests: RequestCache, leaveOut: Runs['leaveOut']) =>
  (run: LiveRun, { lat, lon }: LatLon, ids: readonly string[], repeat: () => unknown): Reading<DayFrames> =>
    requests.read<DayFrames>(
      'day',
      `${run.build.manifest.buildId}|${lat},${lon}|${ids[0]}|${ids.at(-1)}`,
      async signal => {
        const asked = { lat, lon, frames: ids, signal };
        const [cells, places] = await Promise.all([loadCell(api, run.build, asked), loadPlace(api, run.build, asked)]);
        if (isExcluded(cells)) leaveOut(run, { lat, lon });
        const own = new Map(places.map(frame => [frame.id, frame]));
        return new Map(
          cells.map(cell => {
            const place = own.get(cell.id);
            return [cell.id, place ? atPlace(cell, place) : cell];
          })
        );
      },
      { max: MAX_DAYS, atOnce: AT_ONCE, repeat }
    );
export type DayOf = ReturnType<typeof createDays>;
