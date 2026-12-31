/** The change to newer lists and newer runs. */
import type { ApiClient } from '@av/client';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import { valueOf } from '../../reading.ts';
import type { RequestCache } from '../requests.ts';
import type { Catalogue, Override } from './catalogue.ts';
import { isNewer, isOlderList, isUnread, versionOf, type Version } from './newer.ts';
import type { LiveRun } from './run.ts';

const versionIn = ({ build: { manifest, rolledBackFrom } }: LiveRun): Version => ({ ...manifest, rolledBackFrom });

export function createSuccession(
  { listed, listOf, used, from, under }: Catalogue,
  api: ApiClient,
  requests: RequestCache,
  signal?: AbortSignal
) {
  /** Models whose newer run did not load at the last attempt. */
  const failed = new Set<ModelId>();
  /** Changes to newer runs once all visible data have loaded from them. Until then, and offline, the current ones are used. */
  async function switchTo(newer: Override, keep: () => void): Promise<void> {
    const isComplete = await requests.prefetch(read => under(newer, read));
    signal?.throwIfAborted();
    if (!isComplete) throw new Error('The newer run did not load');
    keep();
  }
  async function switchRun(held: LiveRun): Promise<void> {
    const next = from(await api.latest(held.id, { signal }));
    signal?.throwIfAborted();
    if (next.isWithdrawn()) throw new Error('Run withdrawn');
    if (next.isStored && !held.isStored) throw new Error('The server did not answer');
    if (next.isStored || !(held.isStored || isNewer(versionIn(next), versionIn(held)))) return;
    await switchTo({ run: next }, () => requests.replace('run', held.id, used(next)));
  }
  const mark = (held: LiveRun, isBehind: boolean): void => {
    if (held.isBehind !== isBehind) requests.replace('run', held.id, from(held.build, isBehind));
  };
  /** Changes to the newer run of a list, if it has one. After a second failure in a row the run is marked as outdated. */
  async function renewRun(held: LiveRun, entry: CatalogModelEntry | undefined): Promise<void> {
    /* the next read forgets it (catalogue.ts checked()), and a withdrawal starts a draw; by now the screen may hold its replacement */
    if (held.isWithdrawn()) return;
    const isDue = held.isStored || (entry?.available && isNewer(versionOf(entry), versionIn(held)));
    try {
      if (isDue) await switchRun(held);
      else mark(held, false);
      failed.delete(held.id);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (failed.has(held.id)) mark(held, true);
      failed.add(held.id);
      throw error;
    }
  }
  /**
   * Looks for newer runs of the models in use, and for a newer list. False if it has to look again soon: a model could not be read, or a
   * run is from the storage of the phone.
   */
  async function renew(): Promise<boolean> {
    signal?.throwIfAborted();
    const before = valueOf(listed());
    const entries = await api.catalog({ signal });
    signal?.throwIfAborted();
    const next = listOf(entries, before);
    const errors: unknown[] = [];
    /* a failure of one model does not affect the others */
    const attempt = (go: Promise<void>): Promise<void> => go.catch((error: unknown) => void errors.push(error));
    for (const [id, held] of requests.held<LiveRun>('run')) {
      if (signal?.aborted) break;
      const entry = next.entries.find(({ model }) => model === id);
      await attempt(renewRun(held, entry));
    }
    signal?.throwIfAborted();
    const isWhole = before?.isStored && !next.isStored;
    if (before && (isWhole || !isOlderList(next.entries, before.entries)))
      await attempt(switchTo({ listed: next }, () => requests.replace('catalog', '', next)));
    if (errors.length) throw errors[0];
    const isFromPhone =
      next.isStored || requests.held<LiveRun>('run').some(([, run]) => run.isStored && !run.isWithdrawn());
    return !isFromPhone && !entries.some(isUnread);
  }
  return renew;
}
