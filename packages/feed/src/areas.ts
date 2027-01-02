/** Areas that are saved for offline use: the terrain, the forecast and the airspace of an area, or along a route, for a few days. */
import { nearestOn, type Box, type Pos } from '@av/pilot';
import { DAY_MS } from '@av/air/math';
import type { Reading } from './reading.ts';

/** When saved areas update by themselves: never, on Wi-Fi, or on any link. The values of `@av/packs/policy`, which MCP cannot load. */
export type SyncPolicy = 'manual' | 'wifi' | 'any';

export type Extent = { readonly box: Box } | { readonly line: readonly Pos[] };
/** Downloading, waiting its turn, whole in the served run, or stopped short of whole with nothing running: the values of `@av/packs/status`. */
export type AreaStatus = 'active' | 'waiting' | 'whole' | 'stopped';
export interface SavedArea {
  readonly id: string;
  readonly name: string;
  /** What was framed, or the route: the thumbnail. */
  readonly extent: Extent;
  /** `whole` only when it is whole in the served run and a worker serves it. */
  readonly status: AreaStatus;
  /** Share of the running download, 0 to 1. Null unless active. */
  readonly progress: number | null;
  /** The box served for a model, with the previous extent when a route has moved. Null without a serving worker. */
  heldFor(model: string | null): { readonly box: Box; readonly previous?: Extent } | null;
  /** Time of the newest held forecast, epoch ms, and its last held hour. Null while nothing is held. */
  readonly made: number | null;
  readonly until: number | null;
  /** The cycle of the held run, for example `06Z`, when it differs from the run served. */
  readonly cycle: string | null;
  /** Kept past its run, because no newer run could be held. */
  readonly retained: boolean;
  /** Whether the map and the terrain are stored. */
  readonly map: boolean;
  readonly windgrams: number;
  /** Capped route days held out of the full forecast. Null for an area or a route without a cap. */
  readonly routeDays: { readonly held: number; readonly total: number } | null;
  /** A starred launch or the kept route, which the area follows. It is deleted with them. */
  readonly follows: 'launch' | 'route' | null;
}
/** The size of a download, and whether it fits with room to refresh. It fits while the storage does not say. */
export interface Weight {
  readonly bytes: number;
  readonly fits: boolean;
}
export interface Areas {
  /** Downloading first, then waiting, stopped and whole. */
  readonly list: readonly SavedArea[];
  /** Storage that the browser grants, and that is used, bytes. Null while the browser does not say. */
  readonly room: number | null;
  readonly used: number | null;
  /** Whether the browser keeps the storage when it runs short. Null while it does not say. */
  readonly persisted: boolean | null;
  readonly full: boolean;
  /** Whether a download runs or waits. */
  readonly busy: boolean;
  readonly policy: SyncPolicy;
  /** Whether the browser tells a Wi-Fi link from a cellular one. */
  readonly knowsWifi: boolean;
  /** An iOS browser tab, which Safari may clear: the app added to the Home Screen keeps its own storage. */
  readonly inTab: boolean;
  /** Blank `offline` or `failed` when no estimate can be made. */
  weigh(extent: Extent): Reading<Weight>;
  /** What already covers a frame: a pending download, a covering area that downloads or never held a run, or whole areas together. */
  covering(extent: Extent): AreaStatus | null;
  /** The area that follows a starred launch: of those around it, the one centred nearest (`aroundLaunch`). */
  forLaunch(at: Pos): SavedArea | null;
  /** Lists the new area at once. */
  keep(name: string, extent: Extent): void;
  refresh(id: string): void;
  /** Stops what runs: its areas wait for `retry`. */
  stop(): void;
  /** Downloads every stopped area again. */
  retry(): void;
  /** Does nothing for an area that follows a launch or the route. */
  drop(id: string): void;
  choose(policy: SyncPolicy): void;
  /** Whether a route fits one area, which the kept route needs. */
  routeFits(line: readonly Pos[]): boolean;
  /**
   * The pilot kept the route offline in this tab, or stopped: its area downloads at once where the link allows, else lists or goes.
   * After an `edited` kept route, or an edit that drops it, as v1's `route(false)`, it downloads only where the policy downloads by itself.
   */
  routeKept(edited?: boolean): void;
}

/** Width saved on each side of a route, units: about 6 km. */
export const BESIDE = 95;
const beside = (at: Pos, line: readonly Pos[]): number =>
  Math.min(...line.slice(1).map((to, i) => nearestOn(line[i]!, to, at).off));
const inBox = ([x0, y0, x1, y1]: Box, [x, y]: Pos): boolean => x >= x0 && x <= x1 && y >= y0 && y <= y1;
/** The forecast the device holds for this hour, with the route it covers. */
export function heldAt(area: SavedArea, model: string | null, ms: number) {
  const { made, until } = area;
  if (made === null || until === null || ms < made - DAY_MS || ms >= until) return null;
  const held = area.heldFor(model);
  return held && { box: held.box, extent: held.previous ?? area.extent };
}
/** Whether the device holds the forecast of a model at a place and a moment: inside the held box, and beside a route's line. @internal `@av/sample` reads it. */
export function reaches(area: SavedArea, model: string | null, at: Pos, ms: number): boolean {
  const held = heldAt(area, model, ms);
  return !!held && inBox(held.box, at) && ('box' in held.extent || beside(at, held.extent.line) < BESIDE);
}
