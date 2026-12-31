import { ISA } from '@av/thermodynamics/constants';

/** The versions of the app that a deploy serves. scripts/fronts.ts writes the list; the settings of every version show it (docs/swap.md). */
export interface AppVersion {
  readonly name: string;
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
/** Encoded open route chosen with controlled airspace included. */
export const ROUTE_CONTROLLED_KEY = 'av.route.controlled';
export const ROUTE_SPEED_KEY = 'av.route.speed';
export const ROUTE_MODE_KEY = 'av.route.speedMode';
export const PACKS_KEY = 'av.packs';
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

/** Empty without a connection, and where a page is served in place of the list, as in a development server. */
export const loadVersions = (): Promise<readonly AppVersion[]> =>
  fetch(`/${VERSIONS_FILE}`)
    .then(response => response.json() as Promise<readonly AppVersion[]>)
    .catch(() => []);

/** External forecast links retain the rounded inverse ISA fit from #360 when selecting pressure levels. */
const LINK_ALTITUDE_SCALE_M = 44_330.8,
  LINK_PRESSURE_EXPONENT = 0.190263;
export const linkAltitudeM = (hPa: number): number =>
  LINK_ALTITUDE_SCALE_M * (1 - (hPa / ISA.seaLevelHpa) ** LINK_PRESSURE_EXPONENT);
