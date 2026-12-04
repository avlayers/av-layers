import { signal, type ReadonlySignal } from '@preact/signals';
import type { GeographicBounds } from '@av/contracts/geometry';
import { estimateAssetBytes } from './pack-assets';
import { flagPacks } from './pack-flag';
import { createEstimator, createPack, deletePack, PackQuotaError, syncPack, type PackDownloadDeps } from './pack-download';
import { openPackStore, PACK_CHANNEL, sweepPackStore, type Pack, type PackStore } from './pack-store';

/** One tab downloads at a time. */
const LOCK = 'av-packs';

interface PacksState {
  readonly packs: readonly Pack[];
  /** The pack downloading now, and how far along it is. */
  readonly active: { readonly id: string; readonly done: number; readonly total: number } | null;
  /** Why the last download stopped short. */
  readonly failed: 'full' | 'network' | null;
  /** Bytes the app stores on the device, and the browser's limit; null where the browser does not say. */
  readonly usage: number | null;
  readonly quota: number | null;
}

export interface Packs {
  readonly state: ReadonlySignal<PacksState>;
  /** Bytes a pack of `bounds` would store. */
  estimate(bounds: GeographicBounds, signal: AbortSignal): Promise<number>;
  /** Records a pack and downloads it. A pack with an `id` that exists is replaced when its area changed. */
  add(area: Pick<Pack, 'name' | 'bounds'> & Partial<Pick<Pack, 'id' | 'detail'>>): Promise<void>;
  remove(id: string): Promise<void>;
  /** Brings every pack up to date: resumes what stopped, fetches new runs. `state.failed` says whether any stopped short. */
  sync(): Promise<void>;
  dispose(): void;
}

type Environment = Pick<PackDownloadDeps, 'api' | 'origin' | 'fetch' | 'caches' | 'now'> & {
  readonly store?: () => Promise<PackStore>;
  readonly locks?: Pick<LockManager, 'request'>;
  readonly storage?: Pick<StorageManager, 'estimate' | 'persist'>;
  /** Keeps the screen on while a download runs; resolves to its release. */
  readonly awake?: () => Promise<() => void>;
  /** Called when the device holds its first pack, and when it holds none again. */
  readonly worker?: (wanted: boolean) => Promise<void>;
};

/** The device's packs: the list, and the one download that runs at a time. */
export function createPacks(env: Environment): Packs {
  const state = signal<PacksState>({ packs: [], active: null, failed: null, usage: null, quota: null });
  const patch = (next: Partial<PacksState>) => { state.value = { ...state.value, ...next }; };
  let store: Promise<PackStore> | undefined, running: AbortController | null = null, current: AbortController | null = null, queue: Promise<void> = Promise.resolve();
  const open = () => store ??= (env.store ?? openPackStore)();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(PACK_CHANNEL) : null;

  async function list(): Promise<void> {
    const packs = (await (await open()).getAll('packs')).sort((a, b) => b.createdAt - a.createdAt);
    flagPacks(packs.length > 0);
    const { usage = null, quota = null } = await env.storage?.estimate().catch(() => ({} as StorageEstimate)) ?? {};
    patch({ packs, usage, quota });
  }
  if (channel) channel.onmessage = () => { void list(); };

  /** Runs `work` after the work before it, in this tab and in others. */
  const serial = (work: (signal: AbortSignal) => Promise<void>): Promise<void> => queue = queue.catch(() => {}).then(async () => {
    const controller = running = new AbortController();
    const release = await env.awake?.().catch(() => undefined);
    try { await (env.locks ? env.locks.request(LOCK, () => work(controller.signal)) : work(controller.signal)); }
    finally { release?.(); running = null; patch({ active: null }); await list().catch(() => {}); }
  });

  /** Syncs the pack `id`; false when it stopped short. A pack deleted meanwhile, here or in another tab, is not a failure. */
  async function syncOne(id: string, outer: AbortSignal): Promise<boolean> {
    const deps = { ...env, store: await open() }, controller = current = new AbortController(), { signal } = controller;
    const abort = () => controller.abort();
    outer.addEventListener('abort', abort, { once: true });
    if (outer.aborted) abort();
    patch({ active: { id, done: 0, total: 0 } });
    try { await syncPack(deps, id, signal, ({ done, total }) => { if (!signal.aborted) patch({ active: { id, done, total } }); }); }
    catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === 'PackChangedError')) return true;
      patch({ failed: error instanceof PackQuotaError ? 'full' : 'network' });
      return false;
    } finally { outer.removeEventListener('abort', abort); current = null; }
    return true;
  }
  const estimate = createEstimator(env);

  void list().catch(() => {});
  return {
    state,
    async estimate(bounds, signal) { return await estimate({ bounds, detail: [] }, signal) + estimateAssetBytes(bounds); },
    async add(area) {
      const db = await open(), old = area.id === undefined ? undefined : await db.get('packs', area.id);
      // A pack whose area moved starts over; the sweep after its download drops what the old area held.
      if (old) await db.put('packs', { ...old, name: area.name, bounds: area.bounds, detail: area.detail ?? [], builds: old.builds.map(build => ({ ...build, held: false })) });
      const pack = old ?? await createPack(db, area, (env.now ?? Date.now)());
      void env.storage?.persist().catch(() => false);
      await env.worker?.(true).catch(() => {});
      await list();
      return serial(async signal => { patch({ failed: null }); await syncOne(pack.id, signal); });
    },
    async remove(id) {
      // Only the pack's own download stops; a pack another tab is downloading stops when its next write finds it gone.
      if (state.value.active?.id === id) current?.abort();
      const db = await open();
      await deletePack({ ...env, store: db }, id);
      if (!(await db.count('packs'))) await env.worker?.(false).catch(() => {});
      await list();
    },
    sync: () => serial(async signal => {
      const db = await open();
      await sweepPackStore(db, env.caches, (env.now ?? Date.now)());
      patch({ failed: null });
      // One pack failing (a model's run not yet whole) leaves the others their turn.
      for (const pack of await db.getAll('packs')) if (!signal.aborted) await syncOne(pack.id, signal);
    }),
    dispose() { running?.abort(); channel?.close(); void store?.then(db => db.close()); }
  };
}
