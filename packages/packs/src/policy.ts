// Import-free but for storage keys: when saved areas update on their own. Each app reads its own link and passes what it found.
import { POLICY_KEY } from '@av/versions';

/** When saved areas update on their own: never, on Wi-Fi, or on any connection. */
export type SyncPolicy = 'manual' | 'wifi' | 'any';

/** What the page knows of its network: offline, asking for less data (Save-Data, 2G), on a reported Wi-Fi link. */
interface Link { readonly offline: boolean; readonly constrained: boolean; readonly wifi: boolean }

/** The policy stored under `POLICY_KEY`, read by `read`; `wifi` when unset or unknown. */
export function readPolicy(read: (key: string) => string | null): SyncPolicy {
  const value = read(POLICY_KEY);
  return value === 'manual' || value === 'any' ? value : 'wifi';
}

/** Whether `policy` lets saved areas update on `link`. A fast connection can still be cellular, so `wifi` needs a reported Wi-Fi link. */
export function autoDownload(policy: SyncPolicy, { offline, constrained, wifi }: Link): boolean {
  if (policy === 'manual' || offline || constrained) return false;
  return policy === 'any' || wifi;
}

/** Calls `check` when the browser goes on- or offline or another tab changes the policy; returns the unsubscribe. */
export function watchPolicy(check: () => void): () => void {
  const settings = (event: StorageEvent) => { if (event.key === POLICY_KEY) check(); };
  window.addEventListener('online', check);
  window.addEventListener('offline', check);
  window.addEventListener('storage', settings);
  return () => {
    window.removeEventListener('online', check);
    window.removeEventListener('offline', check);
    window.removeEventListener('storage', settings);
  };
}
