/** Areas that are saved for offline use: the terrain, the forecast and the airspace of an area, or along a route, for a few days. */
import type { GeographicBounds } from '@av/contracts/geometry';
import { latLon, nearestOn, type Box, type Pos } from '@av/pilot';
import { MAX_SIDE_KM, sideKm } from '@av/packs/cover';
import type { SyncPolicy } from '@av/packs/policy';
import type { PackStatus } from '@av/packs/status';
import { DAY_MS } from '@av/air/math';
import type { Reading } from './reading.ts';

export type { SyncPolicy };

export type Extent = { readonly box: Box } | { readonly line: readonly Pos[] };
/** Downloading, waiting its turn, whole in the served run, or stopped short of whole with nothing running. */
export type AreaStatus = PackStatus;
export interface SavedArea {
  readonly id: string;
  readonly name: string;
  /** What was framed, or the route: the thumbnail. */
  readonly extent: Extent;
  /** `whole` only when it is whole in the served run and a worker serves it. */
  readonly status: AreaStatus;
  /** Share of the running download, 0 to 1. Null unless active. */
  readonly progress: number | null;
  /** The box whose stored run the device draws for a model, the old box while a moved area refills. Null without a serving worker. */
  heldFor(model: string | null): { readonly box: Box } | null;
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
  /** The days of a route that are held, of all its days. Null for an area. */
  readonly routeDays: { readonly held: number; readonly total: number } | null;
  /** A starred launch or the kept route, which the area follows: deleted with them, not here. */
  readonly follows: 'launch' | 'route' | null;
}
/** The size of a download, and whether it fits with room to refresh. It fits while the storage does not say. */
export interface Weight {
  readonly bytes: number;
  readonly fits: boolean;
}
export interface Areas {
  /** Downloading first, then waiting, stopped, and the newest whole area. */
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
  /** Blank `offline` or `failed` when no estimate can be made. */
  weigh(extent: Extent): Reading<Weight>;
  /** What already covers a frame: a pending download, a covering area that downloads or never held a run, or whole areas together. */
  covering(extent: Extent): AreaStatus | null;
  /** The area that follows a starred launch. */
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
}

/** A box on the map as west, south, east and north degrees; east is below west over the antimeridian. */
export function boundsOf([x0, y0, x1, y1]: Box): GeographicBounds {
  const north = latLon([x0, y0]);
  const south = latLon([x1, y1]);
  return [north.lon, south.lat, south.lon, north.lat];
}

/** Whether a frame is within the longest side that downloads. A route has no such limit. */
export const fitsSide = (extent: Extent): boolean => !('box' in extent) || sideKm(boundsOf(extent.box)) <= MAX_SIDE_KM;

/** Width saved on each side of a route, units: about 6 km. */
export const BESIDE = 95;
const beside = (at: Pos, line: readonly Pos[]): number =>
  Math.min(...line.slice(1).map((to, i) => nearestOn(line[i]!, to, at).off));
const inBox = ([x0, y0, x1, y1]: Box, [x, y]: Pos): boolean => x >= x0 && x <= x1 && y >= y0 && y <= y1;
/** The box whose forecast of a model the device holds for a moment: from a day before the forecast to its last hour. */
export function heldAt(area: SavedArea, model: string | null, ms: number): Box | null {
  const { made, until } = area;
  if (made === null || until === null || ms < made - DAY_MS || ms >= until) return null;
  return area.heldFor(model)?.box ?? null;
}
/** Whether the device holds the forecast of a model at a place and a moment: inside the held box, and beside a route's line. @internal `@av/sample` reads it. */
export function reaches(area: SavedArea, model: string | null, at: Pos, ms: number): boolean {
  const box = heldAt(area, model, ms);
  const { extent } = area;
  return !!box && inBox(box, at) && ('box' in extent || beside(at, extent.line) < BESIDE);
}
