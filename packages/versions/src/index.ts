/** The versions of the app that a deploy serves. scripts/fronts.ts writes the list; the settings of every version show it (docs/swap.md). */
export interface AppVersion {
  readonly name: string;
  /** Its address, `/` for the one in front. */
  readonly path: string;
}
export const VERSIONS_FILE = 'versions.json';
/** A new value on each device wipe lets either app recognize an old tab before its storage event arrives. */
export const WIPE_KEY = 'av.wipe.v1';

/** Empty without a connection, and where a page is served in place of the list, as in a development server. */
export const loadVersions = (): Promise<readonly AppVersion[]> =>
  fetch(`/${VERSIONS_FILE}`)
    .then(response => response.json() as Promise<readonly AppVersion[]>)
    .catch(() => []);
