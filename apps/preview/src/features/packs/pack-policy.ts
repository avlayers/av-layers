import { autoDownload, readPolicy, watchPolicy, type SyncPolicy } from '@av/packs/policy';
import { POLICY_KEY } from '@av/versions';
import { constrainedNetwork, offWifi } from '../../platform/connection';
import { onNetworkChange } from '../../platform/network';
import { readStored, writeStored } from '../../platform/storage';

export const syncPolicy = (): SyncPolicy => readPolicy(readStored);
export function setSyncPolicy(policy: SyncPolicy): void { writeStored(POLICY_KEY, policy); }
/** Whether the stored policy lets saved areas update on the link the browser reports now. */
export const automatic = (): boolean =>
  autoDownload(syncPolicy(), { offline: globalThis.navigator?.onLine === false, constrained: constrainedNetwork(), wifi: !offWifi() });

/** Recheck download eligibility when the connection or another tab's setting changes. */
export function onPolicyChange(check: () => void): () => void {
  const stopLink = onNetworkChange(check), stopPolicy = watchPolicy(check);
  return () => { stopLink(); stopPolicy(); };
}
