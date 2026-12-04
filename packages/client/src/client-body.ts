import type { PreparationLease } from './client-preparation-budget.ts';

export class InvalidApiResponseError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = 'InvalidApiResponseError';
  }
}

/**
 * Reads `response`'s body into one buffer of at most `limit` bytes, cancelling the stream on abort, overflow or error.
 * `reserve` pays for each buffer before it is allocated; the result's `release` frees the last one.
 */
export async function readBoundedBody(response: Response, limit: number, signal?: AbortSignal, reserve: (bytes: number) => PreparationLease | undefined = () => undefined): Promise<{ bytes: Uint8Array; release(): void }> {
  const declared = Number(response.headers.get('content-length'));
  if (declared > limit) {
    await response.body?.cancel().catch(() => {});
    throw new InvalidApiResponseError('Response exceeds byte budget');
  }
  if (!response.body) throw new InvalidApiResponseError('Response body is missing');
  const reader = response.body.getReader();
  let lease: PreparationLease | undefined, cancellation: Promise<void> | undefined, total = 0, chunks = 0;
  const abort = () => { cancellation ??= reader.cancel(signal?.reason).catch(() => {}); };
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  try {
    const initial = Number.isSafeInteger(declared) && declared > 0 ? declared : Math.min(1024, limit);
    lease = reserve(initial);
    let bytes = new Uint8Array(initial);
    signal?.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (++chunks > 65_536) throw new InvalidApiResponseError('Response fragmentation exceeds budget');
      if (total + value.length > limit) throw new InvalidApiResponseError('Response exceeds byte budget');
      if (total + value.length > bytes.length) {
        const size = Math.min(limit, Math.max(total + value.length, bytes.length * 2));
        const grownLease = reserve(size);
        try {
          const grown = new Uint8Array(size);
          grown.set(bytes.subarray(0, total));
          bytes = grown;
        } catch (error) { grownLease?.release(); throw error; }
        lease?.release(); lease = grownLease;
      }
      bytes.set(value, total);
      total += value.length;
    }
    const held = lease;
    lease = undefined;
    return { bytes: bytes.subarray(0, total), release: () => held?.release() };
  } finally {
    signal?.removeEventListener('abort', abort);
    await (cancellation ?? reader.cancel().catch(() => {})); reader.releaseLock(); lease?.release();
  }
}
