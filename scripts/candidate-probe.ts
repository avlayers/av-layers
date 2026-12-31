import { createHmac, randomBytes } from 'node:crypto';
import { ApiClient, ApiError, InvalidApiResponseError } from '@av/client';
import { retryDelayMs, waitForRetry } from '@av/client/retry';
import { encodeBoundedJson, probeKey, probeMessage, PROBE_LIMIT, PROBE_LIFETIME_MS, PROBE_PREFIX, type ManifestV5, type PublicationProbe } from '@av/contracts';
import type { PublicationAuthority } from '../apps/batch/src/authority.js';
import { readPointer, rollback, type RecordedActivation } from '../apps/batch/src/publication.js';
import type { ObjectStorage } from '../apps/batch/src/storage.js';
import { confirmActivation } from './activation-confirm.js';
import { probeApi, readResponseBytes, verifyPublishedForecast } from './smoke-api.js';

/** Fallback pause before repeating a busy probe request when `Retry-After` is absent. */
const PROBE_RETRY_BACKOFF_MS = 200;

interface Context {
  store: ObjectStorage;
  authority: PublicationAuthority;
  apiBaseUrl: string;
  signal: AbortSignal;
}

export interface Candidate {
  manifest: ManifestV5;
  entry: PublicationProbe['entry'];
  digest: string;
}

/** Only a completed pinned read with a content or decode fault can count toward rollback. */
class ContentFault extends Error {}

export async function probeCandidate({ store, authority, apiBaseUrl, signal }: Context, { manifest, entry, digest }: Candidate) {
  const nonce = randomBytes(16).toString('hex'), key = probeKey(nonce);
  const probe: PublicationProbe = {
    model: manifest.model, environment: authority.environment, entry, digest,
    expires: Date.now() + PROBE_LIFETIME_MS, secret: randomBytes(32).toString('hex')
  };
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(PROBE_LIFETIME_MS)]);
  let resource: string | undefined;
  const retryWait = async (response: Response, attempt: number, waitSignal: AbortSignal): Promise<boolean> => {
    if (attempt > 0) return false;
    const delay = retryDelayMs(response.headers.get('retry-after'), PROBE_RETRY_BACKOFF_MS);
    if (delay >= probe.expires - Date.now()) return false;
    await waitForRetry(delay, waitSignal);
    return true;
  };
  const signed: typeof fetch = async (input, init) => {
    resource = undefined;
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== apiBaseUrl) throw new Error('Unexpected probe origin');
    const mac = createHmac('sha256', probe.secret).update(probeMessage(probe, url)).digest('hex');
    const headers = new Headers(init?.headers);
    headers.set('authorization', `AV-Probe ${nonce}.${mac}`);
    const target = new URL(url);
    target.pathname = PROBE_PREFIX + url.pathname;
    const requestSignal = init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline;
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(target, { ...init, headers, signal: requestSignal, redirect: 'error', cache: 'no-store' });
      if (response.headers.get('x-av-probe') !== '1' || !response.headers.get('cache-control')?.includes('no-store')) {
        await response.body?.cancel();
        if (response.status >= 500 && response.status < 600 && await retryWait(response, attempt, requestSignal)) continue;
        throw new Error('Worker lacks private publication probes');
      }
      if (response.status === 503) {
        const bytes = await readResponseBytes(response, 8192);
        const problem = JSON.parse(new TextDecoder().decode(bytes)) as { title?: string; detail?: string };
        if (problem.title === 'publication-invalid') throw new ContentFault(`${url.pathname}${url.search} ${problem.detail}`);
        if (await retryWait(response, attempt, requestSignal)) continue;
        throw new Error('Worker unavailable during publication probe');
      }
      if (response.ok) resource = url.pathname + url.search;
      return response;
    }
  };
  try {
    await store.put(key, encodeBoundedJson(probe, PROBE_LIMIT), { ifNoneMatch: '*', signal: deadline }, 'application/json');
    await probeApi({ baseUrl: apiBaseUrl, model: manifest.model, expectedBuild: manifest, candidate: entry.buildId, fetchImpl: signed, signal: deadline });
  } catch (error) {
    deadline.throwIfAborted();
    if (resource && (error instanceof SyntaxError || error instanceof InvalidApiResponseError)) {
      throw new ContentFault(`${resource} ${error.message}`, { cause: error });
    }
    throw error;
  } finally {
    try {
      await store.delete([key], AbortSignal.timeout(5_000));
    } catch (error) {
      const message = String(error).replaceAll(nonce, '[redacted]').replaceAll(probe.secret, '[redacted]');
      console.warn(JSON.stringify({ event: 'publication-probe-cleanup-warning', model: manifest.model, buildId: entry.buildId, error: message }));
    }
  }
}

/** Reproduce the same fault twice on fresh reads, then attempt one guarded rollback. */
export async function recoverPublication(context: Context, failed: RecordedActivation, candidate: Candidate) {
  const { signal, store, authority, apiBaseUrl } = context;
  const { model } = candidate.manifest, { activation } = failed;
  if (activation.kind !== 'publish' || !activation.previousBuildId) return;
  const { pointer, etag } = await readPointer(store, model, signal);
  if (!etag || pointer?.epoch !== failed.epoch || pointer.latestBuildId !== activation.buildId ||
    pointer.activations?.[0]?.seq !== activation.seq) return;
  try {
    const latest = await new ApiClient({ baseUrl: apiBaseUrl }).latest(model, { signal });
    if (latest.manifest.buildId !== activation.buildId) return;
  } catch (error) {
    // /latest reads the active manifest too. Its failure never counts as a pinned fault.
    if (!(error instanceof ApiError && error.status === 503 && error.code === 'publication-invalid')) throw error;
  }
  let fault: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted();
    try { await probeCandidate(context, candidate); return; }
    catch (error) {
      if (!(error instanceof ContentFault) || (fault && error.message !== fault)) return;
      fault = error.message;
    }
  }
  signal.throwIfAborted();
  let recorded: RecordedActivation | undefined, prior: ManifestV5 | undefined;
  await rollback(store, model, activation.previousBuildId, authority, Date.now(), {
    guard: { ...failed, etag }, signal,
    preflight: async (manifest, entry, digest) => {
      await probeCandidate(context, { manifest, entry, digest });
      prior = manifest;
    },
    onActivation: value => { recorded = value; }
  });
  if (!recorded || !prior) throw new Error('Missing recovery activation');
  const manifest = prior;
  const report = { fault, failed, restored: recorded };
  try {
    const outcome = await confirmActivation({
      store, environment: authority.environment, model, recorded, apiBaseUrl, signal,
      probe: () => verifyPublishedForecast({ baseUrl: apiBaseUrl, manifest, signal })
    });
    return { ...report, status: outcome.status, receiptError: outcome.receiptError };
  } catch (error) {
    return { ...report, status: 'unresolved', error: String(error) };
  }
}
