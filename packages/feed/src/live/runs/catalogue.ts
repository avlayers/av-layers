/** The models of a server with their runs, and the change to newer ones. */
import type { ApiClient, PinnedBuild } from '@av/client';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import { ready, unserved, valueOf, type Reading } from '../../reading.ts';
import type { RequestCache } from '../requests.ts';
import { isBehind, isNewer, isUnread, versionOf, withLast, type Version } from './newer.ts';
import { runFrom, type LiveRun } from './run.ts';

/** The models of a server, and the time of the list, epoch ms. */
export interface ModelList {
  readonly entries: readonly CatalogModelEntry[];
  readonly at: number;
}
/** Replaces the current list or a run while `prefetch` loads newer data. */
interface Override {
  readonly run?: LiveRun;
  readonly listed?: ModelList;
}
const versionIn = ({ build: { manifest, rolledBackFrom } }: LiveRun): Version => ({ ...manifest, rolledBackFrom });

/** The run `before` runs earlier than the newest one; null if it was not kept. */
async function earlier(
  api: ApiClient,
  model: ModelId,
  newest: PinnedBuild,
  before: number,
  signal: AbortSignal
): Promise<PinnedBuild | null> {
  const cycleOf = ({ cycle }: { readonly cycle: string }) => Date.parse(cycle);
  const older = (newest.retained ?? [])
    .filter(run => cycleOf(run) < cycleOf(newest.manifest) && !api.isWithdrawn(model, run.buildId))
    .sort((a, b) => cycleOf(b) - cycleOf(a))
    .filter(({ cycle }, i, all) => all.findIndex(run => run.cycle === cycle) === i)[before - 1];
  return older ? api.run(model, older.buildId, { signal }) : null;
}

/** Told for every run that has loaded. */
export type OnRun = (buildId: string, isStored: boolean) => void;
export function createCatalogue(api: ApiClient, requests: RequestCache, now: () => number, onRun: OnRun) {
  let override: Override = {};
  const liveRun = (build: PinnedBuild): LiveRun => {
    const made = runFrom(build, now);
    onRun(build.manifest.buildId, made.isStored);
    return made;
  };
  const listed = (): Reading<ModelList> =>
    override.listed
      ? ready(override.listed)
      : requests.read<ModelList>('catalog', '', async (signal, publish, before) => {
          const entries = await api.catalog({ signal });
          const list = { entries: withLast(entries, before?.entries ?? [], now()), at: now() };
          if (!entries.some(isUnread)) return list;
          publish(list);
          throw new Error('The server could not read all models');
        });
  const newest = (model: ModelId): Reading<LiveRun> =>
    override.run?.id === model
      ? ready(override.run)
      : requests.read('run', model, async signal => liveRun(await api.latest(model, { signal })));
  /** The newest run of a model, or the one `before` runs earlier. */
  const run = (model: ModelId, before = 0): Reading<LiveRun> => {
    const last = newest(model);
    if (!before || last.state !== 'ready') return last;
    const { build } = last.value;
    return requests.read('older', `${build.manifest.buildId}|${before}`, async signal => {
      const older = await earlier(api, model, build, before, signal);
      return older ? liveRun(older) : unserved('archive');
    });
  };

  /** Changes to newer runs once all visible data have loaded from them. Until then, and offline, the current ones are used. */
  async function switchTo(to: Override, keep: () => void): Promise<void> {
    const isComplete = await requests.prefetch(read => {
      override = to;
      try {
        read();
      } finally {
        override = {};
      }
    });
    if (!isComplete) throw new Error('The newer run did not load');
    keep();
  }
  async function switchRun(held: LiveRun): Promise<void> {
    const next = liveRun(await api.latest(held.id));
    if (next.isStored || !(held.isStored || isNewer(versionIn(next), versionIn(held)))) return;
    await switchTo({ run: next }, () => requests.replace('run', held.id, next));
  }
  /**
   * Looks for newer runs of the models in use, and for a newer list. False if it has to look again soon: a model could not be read, or a
   * run is from the storage of the phone.
   */
  async function renew(): Promise<boolean> {
    const before = valueOf(listed());
    const entries = await api.catalog();
    const next: ModelList = { entries: withLast(entries, before?.entries ?? [], now()), at: now() };
    const errors: unknown[] = [];
    /* a failure of one model does not affect the others */
    const attempt = (go: Promise<void>): Promise<void> => go.catch((error: unknown) => void errors.push(error));
    for (const [, held] of requests.held<LiveRun>('run')) {
      const entry = next.entries.find(({ model }) => model === held.id);
      const isDue = held.isStored || (entry?.available && isNewer(versionOf(entry), versionIn(held)));
      if (isDue) await attempt(switchRun(held));
    }
    if (before && !isBehind(next.entries, before.entries))
      await attempt(switchTo({ listed: next }, () => requests.replace('catalog', '', next)));
    if (errors.length) throw errors[0];
    return !entries.some(isUnread) && !requests.held<LiveRun>('run').some(([, { isStored }]) => isStored);
  }
  return { listed, run, renew };
}
