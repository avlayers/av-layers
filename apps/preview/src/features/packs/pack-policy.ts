import { onNetworkChange, type SyncPolicy } from '../../platform/network';
import { readStored, writeStored } from '../../platform/storage';

const PACK_POLICY = 'av.packs.network';
export function syncPolicy(): SyncPolicy {
  const value = readStored(PACK_POLICY);
  return value === 'manual' || value === 'any' ? value : 'wifi';
}
export function setSyncPolicy(policy: SyncPolicy): void { writeStored(PACK_POLICY, policy); }

/** Recheck download eligibility when the connection or another tab's setting changes. */
export function onPolicyChange(check: () => void): () => void {
  const stop = onNetworkChange(check);
  const settings = (event: StorageEvent) => { if (event.key === PACK_POLICY) check(); };
  window.addEventListener('online', check);
  window.addEventListener('offline', check);
  window.addEventListener('storage', settings);
  return () => {
    stop();
    window.removeEventListener('online', check);
    window.removeEventListener('offline', check);
    window.removeEventListener('storage', settings);
  };
}
