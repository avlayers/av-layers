/** Compares lists of models. A server can return an older list than before, and the browser can return a cached one. */
import type { CatalogModelEntry } from '@av/contracts/publication';

export interface Version {
  readonly cycle?: string | undefined;
  readonly buildId?: string | undefined;
  /** Builds that were withdrawn and replaced by this one. */
  readonly rolledBackFrom?: readonly string[] | undefined;
}
/** A later cycle, a later build of the same cycle, or a rollback by the server. */
export function isNewer({ cycle, buildId, rolledBackFrom }: Version, than: Version): boolean {
  const [made, before] = [cycle, than.cycle].map(time => Date.parse(time ?? ''));
  if (made! > before!) return true;
  if (buildId === undefined || than.buildId === undefined || buildId === than.buildId) return false;
  /* the name of a build starts with its time */
  return (made === before && buildId > than.buildId) || (rolledBackFrom?.includes(than.buildId) ?? false);
}
/** The list as runs: each entry has the latest build of its model. */
export const versionOf = ({ cycle, latestBuildId, rolledBackFrom }: CatalogModelEntry): Version => ({
  cycle,
  buildId: latestBuildId,
  rolledBackFrom
});
/** The server could not read its own storage. The next request can succeed. */
export const isUnread = ({ error }: CatalogModelEntry): boolean => error === 'publication-unavailable';
/** A list in which a model that is not available keeps its last entry, until that run expires. */
export const withLast = (
  list: readonly CatalogModelEntry[],
  before: readonly CatalogModelEntry[],
  now: number
): readonly CatalogModelEntry[] =>
  list.map(entry => {
    if (entry.available) return entry;
    const last = before.find(({ model }) => model === entry.model);
    return last?.available && Date.parse(last.expiresAt ?? '') > now ? last : entry;
  });
/** Whether a list has fewer models than the one before, or an older run of one. */
export const isOlderList = (list: readonly CatalogModelEntry[], before: readonly CatalogModelEntry[]): boolean =>
  before.some(entry => {
    const now = list.find(({ model }) => model === entry.model);
    if (!now) return true;
    return isNewer(versionOf(entry), versionOf(now)) && !isNewer(versionOf(now), versionOf(entry));
  });
