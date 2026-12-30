import { renderSVG } from 'uqr';
import { distanceM } from '../map/mercator';
import type { Turnpoint } from '@av/client/route/model';
import { waypoints as nameWaypoints, type Waypoint as TaskPoint } from '@av/client/route/tasks';

export { taskFile, xctrackCode, xctrackLink } from '@av/client/route/tasks';

export interface Waypoint extends TaskPoint {
  readonly altSource: 'dem' | 'launch' | 'unknown';
}

/** Maximum horizontal distance (m) for a turnpoint to match a catalog launch as that exact launch (covers 1e-5° route encoding). */
const EXACT_LAUNCH_M = 2;

type LaunchLookup = (at: { lat: number; lon: number }, radiusM: number) => { readonly lat: number; readonly lon: number; readonly altitude?: number } | null;

interface WaypointOptions {
  readonly launchName?: (at: Turnpoint) => string | undefined;
  /** Explicitly confirmed launch elevations (m MSL) per turnpoint, used when DEM ground height is absent. */
  readonly launchAltM?: readonly (number | null | undefined)[];
  /** Launch lookup used only for exact-coordinate matches (within `EXACT_LAUNCH_M`), never nearby neighbors. */
  readonly launch?: LaunchLookup;
}

function finite(value: number | null | undefined): number | undefined {
  return value != null && Number.isFinite(value) ? value : undefined;
}

/** Catalog altitude (m MSL) only when `point` coincides with a launch within `EXACT_LAUNCH_M`. */
function exactLaunchAltitude(point: Turnpoint, launch?: LaunchLookup): number | undefined {
  const site = launch?.(point, EXACT_LAUNCH_M);
  if (!site || !Number.isFinite(site.altitude)) return undefined;
  return distanceM(point, site) <= EXACT_LAUNCH_M ? site.altitude : undefined;
}

/** Prefer DEM ground, then a confirmed launch height or exact catalogue match. */
export function waypoints(points: readonly Turnpoint[], groundM: readonly number[], options: WaypointOptions = {}): Waypoint[] {
  const resolved = points.map((point, i) => {
    const dem = finite(groundM[i]);
    const alt = dem ?? finite(options.launchAltM?.[i]) ?? finite(point.launchAltM) ?? exactLaunchAltitude(point, options.launch);
    const altSource = dem !== undefined ? 'dem' : alt !== undefined ? 'launch' : 'unknown';
    return { ...point, altM: alt ?? null, altSource } as const;
  });
  return nameWaypoints(resolved, options.launchName);
}

/** A QR code of `text` (the page's link, or the XCTrack task), or null where it holds too much. */
export function qrSvg(text: string): string | null {
  try { return renderSVG(text, { border: 2 }); } catch { return null; }
}

/** Saves `file` through the browser's download. */
export function download(file: { name: string; type: string; text: string }): void {
  const url = URL.createObjectURL(new Blob([file.text], { type: file.type }));
  const link = Object.assign(document.createElement('a'), { href: url, download: file.name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
