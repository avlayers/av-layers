/** What counts as newer. A server can lag behind its own list, and the phone may answer in its place with what it kept days ago. */
import type { CatalogModelEntry } from '@av/contracts/publication';

export interface Version {
  readonly cycle?: string | undefined;
  readonly buildId?: string | undefined;
  /** Builds that were taken back for this one. */
  readonly rolledBackFrom?: readonly string[] | undefined;
}
/** A later cycle, a later build of the same one, or a step back that the server took on purpose. */
export function isNewer({ cycle, buildId, rolledBackFrom }: Version, than: Version): boolean {
  const [made, before] = [cycle, than.cycle].map(time => Date.parse(time ?? ''));
  if (made! > before!) return true;
  if (buildId === undefined || than.buildId === undefined || buildId === than.buildId) return false;
  /* a build begins its name with the time it was made */
  return (made === before && buildId > than.buildId) || (rolledBackFrom?.includes(than.buildId) ?? false);
}
/** The list of the server as a run of it: an entry says which build is its latest. */
export const versionOf = ({ cycle, latestBuildId, rolledBackFrom }: CatalogModelEntry): Version => ({
  cycle,
  buildId: latestBuildId,
  rolledBackFrom
});
/** Whether a list lacks a model of the one before, or knows only an older run of it. */
export const isBehind = (list: readonly CatalogModelEntry[], before: readonly CatalogModelEntry[]): boolean =>
  before.some(entry => {
    const now = list.find(({ model }) => model === entry.model);
    if (!now) return true;
    return isNewer(versionOf(entry), versionOf(now)) && !isNewer(versionOf(now), versionOf(entry));
  });
