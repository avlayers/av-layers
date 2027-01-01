/** A worker or another tab can learn of a withdrawal even if this tab never reaches the server. */
import type { ApiClient } from '@av/client';
import { PACK_CHANNEL } from '@av/packs/reply';
import { PACKS_KEY } from '@av/versions';
import type { Storage } from './catalogue.ts';

export function watchWithdrawals(api: ApiClient, now: () => number, storage: Storage, signal?: AbortSignal) {
  if (!signal || !('indexedDB' in globalThis)) return;
  const read = async (): Promise<void> => {
    try {
      const { readWithdrawals } = await import('../areas/index.ts');
      if (signal.aborted) return;
      const decisions = await readWithdrawals();
      if (!signal.aborted) api.rollbacks.merge(decisions, now());
    } catch {
      /* Blocked storage must not prevent reading the live catalogue. */
    }
  };
  const check = () => {
    /* Do not load pack code or open a database on a device without packs. */
    if (storage.isListStored()) return read();
    try {
      if (globalThis.localStorage?.getItem(PACKS_KEY) === '1') return read();
    } catch {
      /* Device storage is inaccessible. */
    }
  };
  try {
    const channel = new BroadcastChannel(PACK_CHANNEL);
    channel.onmessage = ({ data }) => {
      if (data === 'changed') void check();
    };
    signal.addEventListener('abort', () => channel.close(), { once: true });
  } catch {
    /* Without a channel the next wake or renewal still checks the database. */
  }
  return check;
}
