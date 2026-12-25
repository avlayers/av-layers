/** The list of models a server has and the run of each, and how newer ones take their place. */
import type { ApiClient, PinnedBuild } from '@av/client';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import { ready, unserved, valueOf, type Reading } from '../../reading.ts';
import type { Asks } from '../asks.ts';
import { isBehind, isNewer, versionOf, type Version } from './newer.ts';
import { runFrom, type LiveRun } from './run.ts';

/** The models of a server, and when it said so, epoch ms. */
export interface Listed {
  readonly entries: readonly CatalogModelEntry[];
  readonly at: number;
}
/** What a rehearsal puts in the place of what is here. */
interface Tried {
  readonly run?: LiveRun;
  readonly listed?: Listed;
}
const versionIn = ({ build: { manifest, rolledBackFrom } }: LiveRun): Version => ({ ...manifest, rolledBackFrom });

/** The run `before` runs earlier than the newest one, or null when nobody kept it. */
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

export function createStock(api: ApiClient, asks: Asks, now: () => number) {
  let tried: Tried = {};
  const listed = (): Reading<Listed> =>
    tried.listed
      ? ready(tried.listed)
      : asks.ask('catalog', '', async signal => ({ entries: await api.catalog({ signal }), at: now() }));
  const newest = (model: ModelId): Reading<LiveRun> =>
    tried.run?.id === model
      ? ready(tried.run)
      : asks.ask('run', model, async signal => runFrom(await api.latest(model, { signal }), now));
  /** One model's newest run, or the one `before` runs earlier. */
  const run = (model: ModelId, before = 0): Reading<LiveRun> => {
    const last = newest(model);
    if (!before || last.state !== 'ready') return last;
    const { build } = last.value;
    return asks.ask('older', `${build.manifest.buildId}|${before}`, async signal => {
      const older = await earlier(api, model, build, before, signal);
      return older ? runFrom(older, now) : unserved('archive');
    });
  };

  /** Moves on once everything on the screen has come out of what is newer. Until then, and without a signal, the old one stays. */
  async function move(to: Tried, keep: () => void): Promise<void> {
    const isWhole = await asks.rehearse(ask => {
      tried = to;
      try {
        ask();
      } finally {
        tried = {};
      }
    });
    if (!isWhole) throw new Error('The newer run did not come');
    keep();
  }
  async function moveRun(held: LiveRun): Promise<void> {
    const next = runFrom(await api.latest(held.id), now);
    if (isNewer(versionIn(next), versionIn(held))) await move({ run: next }, () => asks.put('run', held.id, next));
  }
  /** Looks for newer runs of the models in use, and for a newer list. */
  async function renew(): Promise<void> {
    const before = valueOf(listed());
    const next: Listed = { entries: await api.catalog(), at: now() };
    const troubles: unknown[] = [];
    /* one model in trouble does not hold the others back */
    const tryTo = (go: Promise<void>): Promise<void> => go.catch((error: unknown) => void troubles.push(error));
    for (const [, held] of asks.held<LiveRun>('run')) {
      const entry = next.entries.find(({ model }) => model === held.id);
      if (entry?.available && isNewer(versionOf(entry), versionIn(held))) await tryTo(moveRun(held));
    }
    if (before && !isBehind(next.entries, before.entries))
      await tryTo(move({ listed: next }, () => asks.put('catalog', '', next)));
    if (troubles.length) throw troubles[0];
  }
  return { listed, run, renew };
}
