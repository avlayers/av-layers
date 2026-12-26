/** Areas that are saved for offline use: the terrain, the forecast and the airspace of an area, or along a route, for a few days. */
import { nearestOn, type Box, type Pos } from '@av/pilot';
import { DAY_MS } from '@av/sky/math';

export type Extent = { readonly box: Box } | { readonly line: readonly Pos[] };
export interface SavedArea {
  readonly id: string;
  readonly name: string;
  readonly extent: Extent;
  readonly bytes: number;
  /** Time of the forecast, epoch ms, and its number of days. */
  readonly made: number;
  readonly days: number;
  /** Loaded share, 0 to 1, and whether loading stopped before the end. */
  readonly share: number;
  readonly stopped: boolean;
}
export interface Areas {
  readonly list: readonly SavedArea[];
  /** Storage available to the app, bytes. */
  readonly room: number;
  weigh(extent: Extent): number;
  keep(name: string, extent: Extent): void;
  refresh(id: string): void;
  stop(id: string): void;
  drop(id: string): void;
}

/** Width saved on each side of a route, units: about 6 km. */
export const BESIDE = 95;
const beside = (at: Pos, line: readonly Pos[]): number =>
  Math.min(...line.slice(1).map((to, i) => nearestOn(line[i]!, to, at).off));
/** @internal */
export const covers = (extent: Extent, at: Pos): boolean =>
  'box' in extent
    ? at[0] >= extent.box[0] && at[0] <= extent.box[2] && at[1] >= extent.box[1] && at[1] <= extent.box[3]
    : beside(at, extent.line) < BESIDE;
/** Whether an area has data for a moment. */
export const reaches = ({ share, made, days }: SavedArea, ms: number): boolean =>
  share >= 1 && ms >= made - DAY_MS && ms < made + days * DAY_MS;
