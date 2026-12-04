import { signal, type ReadonlySignal } from '@preact/signals';
import type { GeographicBounds } from '@av/contracts/geometry';
import { estimateAssetBytes } from './pack-assets';
import { createPack, deletePack, estimateForecastBytes, PackQuotaError, syncPack, type PackDownloadDeps } from './pack-download';
import { openPackStore, PACK_CHANNEL, sweepPackStore, type Pack, type PackStore } from './pack-store';

/** Set while the device holds a pack, so a visit without one never loads this module. */
const FLAG = 'av.packs';
/** One tab downloads at a time. */
const LOCK = 'av-packs';

export function hasPacks(): boolean {
  try { return localStorage.getItem(FLAG) === '1'; } catch { return false; }
}

export interface PacksState {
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
  /** Brings every pack up to date: resumes what stopped, fetches new runs. */
  sync(): Promise<void>;
  dispose(): void;
}

type Environment = Pick<PackDownloadDeps, 'api' | 'origin' | 'fetch' | 'caches' | 'now'> & {
  readonly store?: () => Promise<PackStore>;
  readonly locks?: Pick<LockManager, 'request'>;
  readonly storage?: Pick<StorageManager, 'estimate' | 'persist'>;
};

/** The device's packs: the list, and the one download that runs at a time. */
export function createPacks(env: Environment): Packs {
  const state = signal<PacksState>({ packs: [], active: null, failed: null, usage: null, quota: null });
  const patch = (next: Partial<PacksState>) => { state.value = { ...state.value, ...next }; };
  let store: Promise<PackStore> | undefined, running: AbortController | null = null, queue: Promise<void> = Promise.resolve();
  const open = () => store ??= (env.store ?? openPackStore)();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(PACK_CHANNEL) : null;

  async function list(): Promise<void> {
    const packs = (await (await open()).getAll('packs')).sort((a, b) => b.createdAt - a.createdAt);
    try { if (packs.length) localStorage.setItem(FLAG, '1'); else localStorage.removeItem(FLAG); } catch { /* private mode */ }
    const { usage = null, quota = null } = await env.storage?.estimate().catch(() => ({} as StorageEstimate)) ?? {};
    patch({ packs, usage, quota });
  }
  if (channel) channel.onmessage = () => { void list(); };

  /** Runs `work` after the work before it, holding the cross-tab lock; a tab that finds it held leaves the work to the holder. */
  const serial = (work: (signal: AbortSignal) => Promise<void>): Promise<void> => queue = queue.catch(() => {}).then(async () => {
    const controller = running = new AbortController();
    const run = async (lock: unknown) => { if (lock !== null) await work(controller.signal); };
    try { await (env.locks ? env.locks.request(LOCK, { ifAvailable: true }, run) : run(true)); }
    finally { running = null; patch({ active: null }); await list().catch(() => {}); }
  });

  async function syncOne(id: string, signal: AbortSignal): Promise<void> {
    const deps = { ...env, store: await open() };
    patch({ active: { id, done: 0, total: 0 }, failed: null });
    try { await syncPack(deps, id, signal, ({ done, total }) => patch({ active: { id, done, total } })); }
    catch (error) {
      if (signal.aborted) return;
      patch({ failed: error instanceof PackQuotaError ? 'full' : 'network' });
      throw error;
    }
  }

  void list().catch(() => {});
  return {
    state,
    async estimate(bounds, signal) { return await estimateForecastBytes(env, { bounds, detail: [] }, signal) + estimateAssetBytes(bounds); },
    async add(area) {
      const db = await open(), old = area.id === undefined ? undefined : await db.get('packs', area.id);
      // A pack whose area moved starts over; the sweep after its download drops what the old area held.
      if (old) await db.put('packs', { ...old, name: area.name, bounds: area.bounds, detail: area.detail ?? [], builds: old.builds.map(build => ({ ...build, held: false })) });
      const pack = old ?? await createPack(db, area, (env.now ?? Date.now)());
      void env.storage?.persist().catch(() => false);
      await list();
      return serial(signal => syncOne(pack.id, signal));
    },
    async remove(id) {
      if (state.value.active?.id === id) running?.abort();
      await deletePack({ ...env, store: await open() }, id);
      await list();
    },
    sync: () => serial(async signal => {
      const db = await open();
      await sweepPackStore(db, env.caches, (env.now ?? Date.now)());
      // One pack failing (a model's run not yet whole) leaves the others their turn.
      let failure: unknown;
      for (const pack of await db.getAll('packs')) {
        if (signal.aborted) return;
        try { await syncOne(pack.id, signal); } catch (error) { failure ??= error; }
      }
      if (failure !== undefined) throw failure;
    }),
    dispose() { running?.abort(); channel?.close(); void store?.then(db => db.close()); }
  };
}
