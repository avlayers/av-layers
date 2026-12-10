/** Bounds a response body independently of its untrusted Content-Length and cancels it on any failure. */
export async function readBoundedBody(response: Response, limit: number, invalid: (reason: 'oversized' | 'truncated' | 'missing') => Error, signal?: AbortSignal, exactLength?: number,
  onChunk?: (chunk: Uint8Array) => void): Promise<Buffer> {
  const declared = response.headers.get('content-length');
  if (!response.body || (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit))) {
    await response.body?.cancel().catch(() => {});
    throw invalid(response.body ? 'oversized' : 'missing');
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [], bytes = exactLength === undefined ? undefined : Buffer.allocUnsafe(exactLength);
  let length = 0;
  const abort = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      signal?.throwIfAborted();
      if (part.value.byteLength > limit - length) throw invalid('oversized');
      onChunk?.(part.value);
      if (bytes) bytes.set(part.value, length); else chunks.push(part.value);
      length += part.value.byteLength;
    }
    signal?.throwIfAborted();
    if (exactLength === undefined ? !length : length !== exactLength) throw invalid(length ? 'truncated' : 'missing');
    return bytes ?? Buffer.concat(chunks, length);
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    reader.releaseLock();
  }
}
