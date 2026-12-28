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
      const signal = init.signal ? AbortSignal.any([init.signal, stall.signal]) : stall.signal;
      const check = (): void => {
        const rest = lastByte + STALL_MS - performance.now();
        if (rest > 0) timer = setTimeout(check, rest);
        else stall.abort(new DOMException('Download stalled', 'TimeoutError'));
      };
      let timer = setTimeout(check, STALL_MS);
      let streamAbort = (): void => {};
      const onAbort = (): void => {
        clearTimeout(timer);
        streamAbort();
      };
      const stopTimer = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const answer = await outside(input, { ...init, signal }).catch((error: unknown) => {
        stopTimer();
        throw error;
      });
      const reader = answer.body?.getReader();
      if (!reader) {
        stopTimer();
        return answer;
      }
      let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
      let finished = false;
      streamAbort = () => {
        stopTimer();
        if (finished) return;
        finished = true;
        void reader.cancel(signal.reason).catch(() => {});
        streamController?.error(signal.reason);
      };
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;
          if (signal.aborted) streamAbort();
        },
        pull: controller =>
          reader.read().then(
            ({ done, value }) => {
              if (finished) return;
              if (done) {
                finished = true;
                stopTimer();
                controller.close();
              } else {
                lastByte = performance.now();
                controller.enqueue(value);
              }
            },
            error => {
              stopTimer();
              if (finished) return;
              finished = true;
              controller.error(error);
            }
          ),
        cancel(reason) {
          finished = true;
          stopTimer();
          return reader.cancel(reason).catch(() => {});
        }
      });
      return new Response(body, answer);
    };
}
