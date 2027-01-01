/** The versions of the app that a deploy serves. scripts/fronts.ts writes the list; the settings of every version show it (docs/swap.md). */
const NAMES = ['v1', 'v2'] as const;
export type Front = (typeof NAMES)[number];
export interface AppVersion {
  readonly name: Front;
  /** Its address, `/` for the one in front. */
  readonly path: string;
}
export const VERSIONS_FILE = 'versions.json';
/** A new value on each device wipe lets either app recognize an old tab before its storage event arrives. */
export const WIPE_KEY = 'av.wipe.v1';

/** Local storage shared by the two apps. Each app reads and migrates its own values. */
export const VIEW_KEY = 'av.view.v1';
export const FIX_KEY = 'av.fix.v1';
export const SAVED_PLACES_KEY = 'av.places.v1';
export const LEGACY_PLACES_KEY = 'preview-favorite-sites';
export const ROUTE_KEY = 'av.route.v1';
/** Legacy second copy of the line chosen with controlled airspace included. */
export const ROUTE_CONTROLLED_KEY = 'av.route.controlled';

/**
 * One av.route.v1 value. A leading 0 or 1 is the clearance flag. Neither occurs in an encoded polyline
 * (ASCII 63–126), so older readers reject a flagged line instead of silently dropping its warning.
 */
export const routeRecord = (line: string, controlled: boolean): string => (controlled ? '1' : '0') + line;

/** Legacy records were bare lines. A failed second write can leave either half newer. Keep any warning until an explicit save. */
export function storedRoute(text: string | null, store?: Pick<Storage, 'getItem'> | null) {
  if (!text) return null;
  if (text[0] === '1' || text[0] === '0') return { line: text.slice(1), controlled: text[0] === '1' };
  try {
    return { line: text, controlled: store?.getItem(ROUTE_CONTROLLED_KEY) != null };
  } catch {
    return { line: text, controlled: true };
  }
}

/** Old shells can still reopen an ordinary line unless their separate warning would give it the wrong meaning. */
export function compatibleRoute(record: string, store: Pick<Storage, 'getItem'> | null) {
  if (record[0] !== '0') return record;
  const line = record.slice(1);
  return storedRoute(line, store)?.controlled ? record : line;
}

export const ROUTE_SPEED_KEY = 'av.route.speed';
export const ROUTE_MODE_KEY = 'av.route.speedMode';
/** v1's recently closed routes, newest first (`route-recent.ts`). */
export const ROUTE_RECENT_KEY = 'av.route.recent';
export const PACKS_KEY = 'av.packs';
/** Offline downloads' network policy: `manual`, `wifi` (absent) or `any`. */
export const POLICY_KEY = 'av.packs.network';
/** The route kept offline (`keptRoute` in `@av/packs/places`). */
export const ROUTE_OFFLINE_KEY = 'av.route.offline';
/** Launches opened lately, newest first, as `{ name, lat, lon }`: their Windgrams go with the offline areas. */
export const RECENT_SITES_KEY = 'preview-recent-sites';
/** Every cache of the app's own files starts with this. A wipe keeps them, so v1 still opens offline in another window. */
export const SHELL_PREFIX = 'av-shell';
/** The cache of the shell's files, which the worker serves offline. */
export const SHELL_CACHE = 'av-shell-v1';
export const UNIT_KEYS = { system: 'av.units', climb: 'av.climbUnit', wind: 'av.windUnit' } as const;
export const LEGACY_UNITS_KEY = 'preview-units';

/** Five-field glidePolar tuple: [ratio, airspeed km/h, start AGL m, extra sink m/s, min arrival AGL m]. */
export type GlidePolarTuple = readonly [ratio: number, speedKmh: number, startM: number, sinkMs: number, goalM: number];

/** A v1 Glide link omits glidePolar when these settings apply. */
export const GLIDE_DEFAULT_POLAR: GlidePolarTuple = [8, 36, 10, 0, 0];

/** Valid [min, max] bounds for each field of glidePolar, in wire units. */
export const GLIDE_POLAR_RANGES = [
  [4, 20],
  [20, 80],
  [0, 3000],
  [0, 5],
  [0, 1000]
] as const;

const roundPolar = (value: number, index: number): number => {
  const [min, max] = GLIDE_POLAR_RANGES[index]!;
  const safe = Number.isFinite(value) ? value : GLIDE_DEFAULT_POLAR[index]!;
  const clamped = Math.min(max, Math.max(min, safe));
  const rounded = Math.round(clamped * 100) / 100;
  return rounded === 0 ? 0 : rounded;
};

export function isDefaultGlidePolar(polar: GlidePolarTuple): boolean {
  return polar.every((value, i) => roundPolar(value, i) === GLIDE_DEFAULT_POLAR[i]);
}

export function parseGlidePolar(text: string | null | undefined): GlidePolarTuple | null {
  if (!text) return null;
  const parts = text.split(',');
  if (parts.length !== 5) return null;
  const parsed: number[] = [];
  for (let i = 0; i < 5; i++) {
    const raw = parts[i]!.trim();
    if (!raw) return null;
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    parsed.push(roundPolar(value, i));
  }
  return parsed as unknown as GlidePolarTuple;
}

export function formatGlidePolar(polar: GlidePolarTuple): string {
  return polar.map((value, i) => String(roundPolar(value, i))).join(',');
}

/** The deployment writes this list oldest first. Both clients accept only a complete deployment. */
export const versionsWith = (front: Front): readonly AppVersion[] =>
  NAMES.map(name => ({ name, path: name === front ? '/' : `/${name}/` }));

export async function loadVersions(): Promise<readonly AppVersion[]> {
  try {
    const response = await fetch(`/${VERSIONS_FILE}`);
    if (!response.ok) return [];
    const data: unknown = await response.json();
    if (!Array.isArray(data) || data.length !== NAMES.length) return [];
    for (const front of NAMES) {
      const versions = versionsWith(front);
      if (versions.every(({ name, path }, i) => data[i]?.name === name && data[i]?.path === path)) return versions;
    }
    return [];
  } catch {
    return [];
  }
}

export { linkAltitudeM } from './altitude.ts';
