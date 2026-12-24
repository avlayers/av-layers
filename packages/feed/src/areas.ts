/** What a pilot keeps on the phone for a valley without a signal: the ground, the forecast and the airspace of an area, or along a route, for a few days. */
import type { Pos } from '@av/pilot';
import type { Box } from './feed.ts';

export type Extent = { readonly box: Box } | { readonly line: readonly Pos[] };
export interface KeptArea {
  readonly id: string;
  readonly name: string;
  readonly extent: Extent;
  readonly bytes: number;
  /** When its forecast was made, epoch ms, and how many days it holds. */
  readonly made: number;
  readonly days: number;
  /** Loaded so far, 0 to 1, and whether loading stopped on the way. */
  readonly share: number;
  readonly stopped: boolean;
}
export interface Areas {
  readonly list: readonly KeptArea[];
  /** Bytes the phone gives the app. */
  readonly room: number;
  weigh(extent: Extent): number;
  keep(name: string, extent: Extent): void;
  refresh(id: string): void;
  stop(id: string): void;
  drop(id: string): void;
}

/** Units to each side of a route that are kept with it: about 6 km. */
export const BESIDE = 95;
const beside = ([x, y]: Pos, line: readonly Pos[]): number => {
  let least = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1]!;
    const dx = line[i]![0] - ax;
    const dy = line[i]![1] - ay;
    const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    least = Math.min(least, Math.hypot(ax + dx * u - x, ay + dy * u - y));
  }
  return least;
};
/** @internal */
export const covers = (extent: Extent, at: Pos): boolean =>
  'box' in extent
    ? at[0] >= extent.box[0] && at[0] <= extent.box[2] && at[1] >= extent.box[1] && at[1] <= extent.box[3]
    : beside(at, extent.line) < BESIDE;
/** Whether an area can show a moment: loaded, and the moment lies in its days. */
export const reaches = ({ share, made, days }: KeptArea, ms: number): boolean =>
  share >= 1 && ms >= made - 86_400_000 && ms < made + days * 86_400_000;
