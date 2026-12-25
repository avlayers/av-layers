/** Which places a run has: the cells of its grid, without those its server leaves out, like the sea or a continent. */
import type { ApiClient, FrameSample } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import type { LatLon } from '@av/pilot';
import { valueOf } from '../../reading.ts';
import type { Asks } from '../asks.ts';
import { cellOf } from '../cells.ts';
import type { LiveRun } from './run.ts';

/** Whether the server left the place of an answer out. */
export const isLeftOut = (frames: readonly Pick<FrameSample, 'layers'>[]): boolean =>
  frames.length > 0 &&
  frames.every(({ layers }) => Object.values(layers).every(cell => cell?.status === 'outside-domain'));

/** A layer every run has everywhere it has anything. */
const EVERYWHERE: LayerId = 'usable-lift-msl';
const MOST = 400;

export function createReach(api: Pick<ApiClient, 'sample'>, asks: Asks) {
  /** Cells that turned out to be left out. The runs of a model share them. */
  const without = new Set<string>();
  const keyOf = (run: LiveRun, place: LatLon): string | null => {
    const cell = cellOf(run.build, place);
    return cell && `${run.id}|${cell}`;
  };
  /** As far as anybody knows. */
  const has = (run: LiveRun, place: LatLon): boolean => {
    const key = keyOf(run, place);
    return key !== null && !without.has(key);
  };
  const leaveOut = (run: LiveRun, place: LatLon): void => {
    const key = keyOf(run, place);
    if (key === null || without.has(key)) return;
    without.add(key);
    asks.tell();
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
    /** Asks the server about a cell nobody knows yet. Until it has answered the run counts as having it. */
    hasForSure(run: LiveRun, place: LatLon): boolean {
      if (!has(run, place)) return false;
      const answer = asks.ask('reach', keyOf(run, place)!, signal => load(run, place, signal), { most: MOST });
      return valueOf(answer) ?? true;
    }
  };
}
export type Reach = ReturnType<typeof createReach>;
