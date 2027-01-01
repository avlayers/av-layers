/** A worker or another tab can learn of a withdrawal even if this tab never reaches the server. */
import type { ApiClient, PinnedBuild } from '@av/client';
import { hasPackRegistry, PACK_CHANNEL } from '@av/packs/reply';
import { PACKS_KEY } from '@av/versions';
export const loadAreaEngine = () =>
  import('./index.ts').then(({ createLiveAreas, mergeWithdrawals }) => ({ createLiveAreas, mergeWithdrawals }));

export function watchWithdrawals(api: ApiClient, now: () => number, isListStored: () => boolean, signal?: AbortSignal) {
  if (!signal || !('indexedDB' in globalThis)) return;
  const read = async (): Promise<void> => {
    try {
      const { mergeWithdrawals } = await loadAreaEngine();
      await mergeWithdrawals(api, now, signal);
    } catch {
      /* Blocked storage must not prevent reading the live catalogue. */
    }
  };
  // The list and latest pointer can have different sources. A stored response or a
  // broadcast is evidence of packs even when localStorage hit its quota.
  let snapshot: Promise<void> | undefined;
  const marked = () => {
    try {
      return globalThis.localStorage?.getItem(PACKS_KEY) === '1';
    } catch {
      return false;
    }
  };
  // A network-only tab can wake after missing both the marker and a broadcast.
  // Check in parallel so a blocked database listing cannot stall network renewal.
  const discover = async () => {
    if ((await hasPackRegistry()) && !signal.aborted) snapshot ??= read();
  };
  const check = (build?: PinnedBuild) => {
    if (build && snapshot) return snapshot;
    if (snapshot || build?.fromDevice || isListStored() || marked()) snapshot = read();
    else if (!build) void discover();
    return snapshot;
  };
  try {
    const channel = new BroadcastChannel(PACK_CHANNEL);
    channel.onmessage = ({ data }) => {
      if (data === 'changed') snapshot = read();
    };
    signal.addEventListener('abort', () => channel.close(), { once: true });
  } catch {
    /* Without a channel the next wake or renewal still checks the database. */
  }
  // Start alongside the first network requests. A lagging server can still name
  // the run withdrawn before this tab opened, so wait before publishing any run.
  if (marked()) snapshot = read();
  return check;
}
