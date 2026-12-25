/** Files nobody else watches over: height tiles, launches, airspace. A slow one may take its time, one that stands still is given up. */

/** The next bytes of a file take no longer than this, ms. */
export const STALL_MS = 20_000;

export const unlessStalled =
  (outside: typeof fetch): typeof fetch =>
  async (input, init = {}) => {
    const stall = new AbortController();
    const giveUp = (): void => stall.abort(new DOMException('No more bytes came', 'TimeoutError'));
    let timer = setTimeout(giveUp, STALL_MS);
    const watched = new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, body) {
        clearTimeout(timer);
        timer = setTimeout(giveUp, STALL_MS);
        body.enqueue(bytes);
      },
      flush: () => clearTimeout(timer)
    });
    const signal = init.signal ? AbortSignal.any([init.signal, stall.signal]) : stall.signal;
    const answer = await outside(input, { ...init, signal });
    return new Response(answer.body?.pipeThrough(watched) ?? null, answer);
  };
