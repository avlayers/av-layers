/** The models of a server with their runs, and the change to newer ones. */
import type { ApiClient, PinnedBuild } from '@av/client';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import { ready, unserved, valueOf, type Reading } from '../../reading.ts';
import type { RequestCache } from '../requests.ts';
import { isBehind, isNewer, versionOf, type Version } from './newer.ts';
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

export function createCatalogue(api: ApiClient, requests: RequestCache, now: () => number) {
  let override: Override = {};
  const listed = (): Reading<ModelList> =>
    override.listed
      ? ready(override.listed)
      : requests.read('catalog', '', async signal => ({ entries: await api.catalog({ signal }), at: now() }));
  const newest = (model: ModelId): Reading<LiveRun> =>
    override.run?.id === model
      ? ready(override.run)
      : requests.read('run', model, async signal => runFrom(await api.latest(model, { signal }), now));
  /** The newest run of a model, or the one `before` runs earlier. */
  const run = (model: ModelId, before = 0): Reading<LiveRun> => {
    const last = newest(model);
    if (!before || last.state !== 'ready') return last;
    const { build } = last.value;
    return requests.read('older', `${build.manifest.buildId}|${before}`, async signal => {
      const older = await earlier(api, model, build, before, signal);
      return older ? runFrom(older, now) : unserved('archive');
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
    const next = runFrom(await api.latest(held.id), now);
    if (isNewer(versionIn(next), versionIn(held)))
      await switchTo({ run: next }, () => requests.replace('run', held.id, next));
  }
  /** Looks for newer runs of the models in use, and for a newer list. */
  async function renew(): Promise<void> {
    const before = valueOf(listed());
    const next: ModelList = { entries: await api.catalog(), at: now() };
    const errors: unknown[] = [];
    /* a failure of one model does not affect the others */
    const attempt = (go: Promise<void>): Promise<void> => go.catch((error: unknown) => void errors.push(error));
    for (const [, held] of requests.held<LiveRun>('run')) {
      const entry = next.entries.find(({ model }) => model === held.id);
      if (entry?.available && isNewer(versionOf(entry), versionIn(held))) await attempt(switchRun(held));
    }
    if (before && !isBehind(next.entries, before.entries))
      await attempt(switchTo({ listed: next }, () => requests.replace('catalog', '', next)));
    if (errors.length) throw errors[0];
  }
  return { listed, run, renew };
}
