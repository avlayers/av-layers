/** The places that a run has: the cells of its grid, without those that its server excludes, such as sea. */
import type { ApiClient, FrameSample } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import type { LatLon } from '@av/pilot';
import { valueOf } from '../../reading.ts';
import { waitMs as pause } from '../../retry.ts';
import { cellOf } from '../cells.ts';
import type { RequestCache } from '../requests.ts';
import type { LiveRun } from './run.ts';

/** Whether an answer says that the place is excluded. */
export const isExcluded = (frames: readonly Pick<FrameSample, 'layers'>[]): boolean =>
  frames.length > 0 &&
  frames.every(({ layers }) => Object.values(layers).every(cell => cell?.status === 'outside-domain'));

/** Every run has this layer, and at every place with data: it is on the grid of the model. The finer grid of the lift has gaps at coasts. */
const PROBE_LAYER: LayerId = 'sfc-temp-c';
const MAX = 400;
/**
 * A probe waits this long after the map is still, ms: time for the draw after a stop to cancel the probes of the cells that a pan or fling
 * passed, so only the cell where the map stops is asked. A still map waits too: dragging a route point or a cut end moves the asked place
 * without moving the map, and the wait lets the next draw cancel the places it passed.
 */
export const SETTLE_MS = 150;

/** `isMoving` says whether the map moves. */
export function createReach(api: Pick<ApiClient, 'sample'>, requests: RequestCache, isMoving: () => boolean) {
  /** Cells known to be excluded. The runs of a model share them. */
  const excluded = new Set<string>();
  const keyOf = (run: LiveRun, place: LatLon): string | null => {
    const cell = cellOf(run.build, place);
    return cell && `${run.id}|${cell}`;
  };
  /** As far as it is known. */
  const has = (run: LiveRun, place: LatLon): boolean => {
    const key = keyOf(run, place);
    return key !== null && !excluded.has(key);
  };
  const leaveOut = (run: LiveRun, place: LatLon): void => {
    const key = keyOf(run, place);
    if (key === null || excluded.has(key)) return;
    excluded.add(key);
    requests.notify();
  };
  const load = async (run: LiveRun, { lat, lon }: LatLon, signal: AbortSignal): Promise<boolean> => {
    const { build } = run;
    const [first] = renderedFrames(build.manifest);
    if (!first) return false;
    do {
      while (isMoving()) await pause(SETTLE_MS, signal);
      /* after the check, so that the draw after a stop comes first */
      await pause(SETTLE_MS, signal);
    } while (isMoving());
    const { frames } = await api.sample(build, { lat, lon, layers: [PROBE_LAYER], frames: [first.id], signal });
    return !isExcluded(frames);
  };
  return {
    has,
    leaveOut,
    /** Requests an unknown cell from the server once the map has stopped. Until the answer arrives, the cell counts as included. */
    hasForSure(run: LiveRun, place: LatLon): boolean {
      if (!has(run, place)) return false;
      const answer = requests.read('reach', keyOf(run, place)!, signal => load(run, place, signal), { max: MAX });
      return valueOf(answer) ?? true;
    }
  };
}
export type Reach = ReturnType<typeof createReach>;
