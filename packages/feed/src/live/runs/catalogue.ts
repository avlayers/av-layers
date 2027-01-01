/** The models of a server with their runs. */
import type { ApiClient, PinnedBuild } from '@av/client';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import { blank, ready, unserved, type Reading } from '../../reading.ts';
import type { Network } from '../network.ts';
import type { RequestCache } from '../requests.ts';
import { isUnread, withLast } from './newer.ts';
import { runFrom, type LiveRun } from './run.ts';
import { watchWithdrawals } from '../areas/device.ts';

/** The models of a server, and the time of the list, epoch ms. */
export interface ModelList {
  readonly entries: readonly CatalogModelEntry[];
  readonly at: number;
  /** From the storage of the phone, which knows only the models of the saved areas. */
  readonly isStored: boolean;
}
/** Takes the place of the current list or run. */
export interface Override {
  readonly run?: LiveRun;
  readonly listed?: ModelList;
}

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

export type Storage = Pick<Network, 'setStored' | 'isListStored'>;
export function createCatalogue(
  api: ApiClient,
  requests: RequestCache,
  now: () => number,
  storage: Storage,
  lifecycle?: AbortSignal
) {
  const checkDevice = watchWithdrawals(api, now, storage.isListStored, lifecycle);
  let override: Override = {};
  /** The server withdraws a run whose data are wrong, including copies saved on the device. */
  const from = (build: PinnedBuild, behind = false): LiveRun => {
    const { model, buildId } = build.manifest;
    return runFrom(build, now, api.isWithdrawn.bind(api, model, buildId), behind);
  };
  /** Call it for every run that is used. */
  const used = (run: LiveRun): LiveRun => {
    if (run.isWithdrawn()) throw new Error('Run withdrawn');
    storage.setStored(run.build.manifest.buildId, run.isStored);
    return run;
  };
  const accept = async (build: PinnedBuild) => {
    if (checkDevice) await checkDevice(build);
    return used(from(build));
  };
  const listOf = (entries: readonly CatalogModelEntry[], before: ModelList | null): ModelList => ({
    entries: withLast(entries, before?.entries ?? [], now()),
    at: now(),
    isStored: storage.isListStored()
  });
  const listed = (): Reading<ModelList> =>
    override.listed
      ? ready(override.listed)
      : requests.read<ModelList>('catalog', '', async (signal, publish, before) => {
          const entries = await api.catalog({ signal });
          const list = listOf(entries, before);
          if (!list.isStored && !entries.some(isUnread)) return list;
          publish(list);
          throw new Error('Not the whole list');
        });
  const newest = (model: ModelId): Reading<LiveRun> =>
    override.run?.id === model
      ? ready(override.run)
      : requests.read('run', model, async signal => accept(await api.latest(model, { signal })));
  /** The catalogue may have changed since the request, including while another model is being refreshed. */
  function checked(answer: Reading<LiveRun>, name: string, key: string): Reading<LiveRun> {
    if (answer.state !== 'ready' || !answer.value.isWithdrawn()) return answer;
    if (answer.value !== override.run) requests.forget(name, key);
    return blank('failed');
  }
  /** The newest run of a model, or the one `before` runs earlier. */
  const run = (model: ModelId, before = 0): Reading<LiveRun> => {
    const last = checked(newest(model), 'run', model);
    if (!before || last.state !== 'ready') return last;
    const { build } = last.value;
    const key = `${build.manifest.buildId}|${before}`;
    const answer = requests.read('older', key, async signal => {
      const older = await earlier(api, model, build, before, signal);
      return older ? accept(older) : unserved('archive');
    });
    return checked(answer, 'older', key);
  };

  /** Reads while a newer list or run takes the place of the current one. */
  function under(newer: Override, read: () => void): void {
    override = newer;
    try {
      read();
    } finally {
      override = {};
    }
  }
  return { listed, run, listOf, used, from, under, checkDevice };
}
export type Catalogue = ReturnType<typeof createCatalogue>;
