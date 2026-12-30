/** The days of a run at one place, each loaded by itself. */
import type { ApiClient, PointFrame } from '@av/client';
import type { LatLon } from '@av/pilot';
import { LOADING, type Reading } from '../reading.ts';
import { atPlace, loadCell, loadPlace } from './point.ts';
import type { RequestCache } from './requests.ts';
import type { Runs } from './runs/index.ts';
import { isExcluded } from './runs/reach.ts';
import type { LiveRun } from './runs/run.ts';

/** A launch row knows which frames it has before decoding their values. */
export type DayFrames = Pick<ReadonlyMap<string, PointFrame>, 'get' | 'has'>;
/** Greatest number of cached days. The time bar has seven days of a place. */
export const MAX_DAYS = 300;
/** Simultaneous days, so that the open one does not share the connection with all others. */
const AT_ONCE = 4;
/** Frames in a request, at most. The server reads the files of this many at once, and needs longer for more. */
const FRAMES = 8;
const inParts = (ids: readonly string[]): readonly (readonly string[])[] =>
  Array.from({ length: Math.ceil(ids.length / FRAMES) }, (_, i) => ids.slice(i * FRAMES, (i + 1) * FRAMES));

/** `ids` are the frames of the day, in their order. `repeat` reads the same place from the newest run. */
export const createDays =
  (api: Pick<ApiClient, 'profile' | 'sample'>, requests: RequestCache, leaveOut: Runs['leaveOut']) =>
  (
    run: LiveRun,
    { lat, lon }: LatLon,
    ids: readonly string[],
    repeat: () => unknown,
    onlyKnown = false
  ): Reading<DayFrames> => {
    const key = `${run.build.manifest.buildId}|${lat},${lon}|${ids[0]}|${ids.at(-1)}`;
    if (onlyKnown && !requests.known('day', key)) return LOADING;
    return requests.read<DayFrames>(
      'day',
      key,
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
  };
export type DayOf = ReturnType<typeof createDays>;
