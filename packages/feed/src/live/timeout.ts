/**
 * A timeout for downloads. A slow one may continue. One that gets no bytes is cancelled, but only once no other one gets any either, because on
 * a weak connection they wait for each other.
 */

/** Longest pause without a byte, ms. */
export const STALL_MS = 20_000;

/** The downloads of one connection. */
export function createStallTimeout() {
  /** Time of the last byte of any download, ms. */
  let lastByte = -Infinity;
  return (outside: typeof fetch): typeof fetch =>
    async (input, init = {}) => {
      const stall = new AbortController();
      const check = (): void => {
        const rest = lastByte + STALL_MS - performance.now();
        if (rest > 0) timer = setTimeout(check, rest);
        else stall.abort(new DOMException('Download stalled', 'TimeoutError'));
      };
      let timer = setTimeout(check, STALL_MS);
      const counted = new TransformStream<Uint8Array, Uint8Array>({
        transform(bytes, body) {
          lastByte = performance.now();
          body.enqueue(bytes);
        },
        flush: () => clearTimeout(timer)
      });
      const signal = init.signal ? AbortSignal.any([init.signal, stall.signal]) : stall.signal;
      const answer = await outside(input, { ...init, signal });
      return new Response(answer.body?.pipeThrough(counted) ?? null, answer);
    };
}
