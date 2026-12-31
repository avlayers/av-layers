import { MINUTE_MS } from '@av/contracts/time';
import type { PinnedBuild } from '@av/client';
import type { CatalogModelEntry } from '@av/contracts/publication';

export const NEW_RUN_CHECK_MS = 5 * MINUTE_MS;
type Run = Pick<PinnedBuild['manifest'], 'cycle' | 'buildId'>;

/**
 * `New` for a later cycle than `shown`, `Updated` for a later build of its cycle (build ids lead with their
 * creation time) or a rollback whose `rolledBackFrom` names `shown`, else null: Update never steps back
 * otherwise, such as to an older run held on the device.
 */
function laterRun(
  next: { cycle?: string | undefined; buildId?: string | undefined; rolledBackFrom?: readonly string[] | undefined },
  shown: Run
): 'New' | 'Updated' | null {
  const cycle = Date.parse(next.cycle ?? ''), shownCycle = Date.parse(shown.cycle);
  if (cycle > shownCycle) return 'New';
  if (cycle === shownCycle && next.buildId !== undefined && next.buildId > shown.buildId) return 'Updated';
  if (next.buildId !== undefined && next.buildId !== shown.buildId && next.rolledBackFrom?.includes(shown.buildId)) return 'Updated';
  return null;
}

/** A latest pointer can lag the catalog or come from local storage. */
export function laterBuild(next: PinnedBuild, shown: PinnedBuild) {
  return laterRun({ cycle: next.manifest.cycle, buildId: next.manifest.buildId, rolledBackFrom: next.rolledBackFrom }, shown.manifest);
}

/** A newer publication or explicit rollback for the run on screen. */
export function catalogUpdate(entry: CatalogModelEntry | undefined, shown: Run) {
  return entry?.available ? laterRun({ cycle: entry.cycle, buildId: entry.latestBuildId, rolledBackFrom: entry.rolledBackFrom }, shown) : null;
}
