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
export const ROUTE_SPEED_KEY = 'av.route.speed';
export const ROUTE_MODE_KEY = 'av.route.speedMode';
export const PACKS_KEY = 'av.packs';
export const UNIT_KEYS = { system: 'av.units', climb: 'av.climbUnit', wind: 'av.windUnit' } as const;
export const LEGACY_UNITS_KEY = 'preview-units';

/** A v1 Glide link omits glidePolar when these settings apply. */
export const GLIDE_DEFAULT_POLAR = [8, 36, 10, 0, 0] as const;

/** Empty without a connection, and where a page is served in place of the list, as in a development server. */
export const loadVersions = (): Promise<readonly AppVersion[]> =>
  fetch(`/${VERSIONS_FILE}`)
    .then(response => response.json() as Promise<readonly AppVersion[]>)
    .catch(() => []);
