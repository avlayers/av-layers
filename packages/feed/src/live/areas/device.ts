/** A worker or another tab can learn of a withdrawal even if this tab never reaches the server. */
import type { ApiClient, PinnedBuild } from '@av/client';
import { hasSavedWithdrawals, PACK_CHANNEL } from '@av/packs/reply';
import { PACKS_KEY } from '@av/versions';
import { waitMs } from '../../retry.ts';

/** A blocked registry gets at most one retry interval before the network can answer. */
const DISCOVERY_MS = 1000;
/** A marked device may need to load the area module as well as open its registry. */
const DEVICE_WAIT_MS = 2000;

export function watchWithdrawals(api: ApiClient, now: () => number, isListStored: () => boolean, signal?: AbortSignal) {
  if (!signal || !('indexedDB' in globalThis)) return;
  const merge = async (): Promise<void> => {
    try {
      const { mergeWithdrawals } = await import('./index.ts');
      await mergeWithdrawals(api, now, signal);
    } catch {
      /* Blocked storage must not prevent reading the live catalogue. */
    }
  };
  const read = () => Promise.race([merge(), waitMs(DEVICE_WAIT_MS)]);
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
    const found = await hasSavedWithdrawals()
      .catch(hasSavedWithdrawals)
      .catch(() => false);
    if (found && !signal.aborted) snapshot ??= read();
  };
  const check = (build?: PinnedBuild) => {
    if (build && snapshot) return snapshot;
    if (snapshot || build?.fromDevice || isListStored() || marked()) snapshot = read();
    else if (!build) void discover();
    return snapshot ?? (build && initial);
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
  const initial = snapshot ?? Promise.race([discover(), waitMs(DISCOVERY_MS)]).then(() => snapshot);
  return check;
}
