/** The places that a run has: the cells of its grid, without those that its server excludes, such as sea. */
import type { ApiClient, FrameSample } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import type { LatLon } from '@av/pilot';
import { valueOf } from '../../reading.ts';
import { cellOf } from '../cells.ts';
import type { RequestCache } from '../requests.ts';
import type { LiveRun } from './run.ts';

/** Whether an answer says that the place is excluded. */
export const isLeftOut = (frames: readonly Pick<FrameSample, 'layers'>[]): boolean =>
  frames.length > 0 &&
  frames.every(({ layers }) => Object.values(layers).every(cell => cell?.status === 'outside-domain'));

/** A layer that every run has wherever it has data. */
const EVERYWHERE: LayerId = 'usable-lift-msl';
const MOST = 400;

export function createReach(api: Pick<ApiClient, 'sample'>, requests: RequestCache) {
  /** Cells known to be excluded. The runs of a model share them. */
  const without = new Set<string>();
  const keyOf = (run: LiveRun, place: LatLon): string | null => {
    const cell = cellOf(run.build, place);
    return cell && `${run.id}|${cell}`;
  };
  /** As far as it is known. */
  const has = (run: LiveRun, place: LatLon): boolean => {
    const key = keyOf(run, place);
    return key !== null && !without.has(key);
  };
  const leaveOut = (run: LiveRun, place: LatLon): void => {
    const key = keyOf(run, place);
    if (key === null || without.has(key)) return;
    without.add(key);
    requests.tell();
  };
  const load = async (run: LiveRun, { lat, lon }: LatLon, signal: AbortSignal): Promise<boolean> => {
    const { build } = run;
    const [first] = renderedFrames(build.manifest);
    if (!first) return false;
    const { frames } = await api.sample(build, { lat, lon, layers: [EVERYWHERE], frames: [first.id], signal });
    return !isLeftOut(frames);
  };
  return {
    has,
    leaveOut,
    /** Asks the server about an unknown cell. Until it answers, the cell counts as included. */
    hasForSure(run: LiveRun, place: LatLon): boolean {
      if (!has(run, place)) return false;
      const answer = requests.ask('reach', keyOf(run, place)!, signal => load(run, place, signal), { most: MOST });
      return valueOf(answer) ?? true;
    }
  };
}
export type Reach = ReturnType<typeof createReach>;
