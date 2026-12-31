/**
 * A timeout for downloads. A slow one may continue up to `maxMs`. One that gets no bytes is cancelled after `stallMs`,
 * only once no other download on the same connection gets any either, because on a weak link they share bandwidth.
 */

/** Longest pause without a byte on any download of the connection, ms. */
export const STALL_MS = 20_000;

/** Longest duration of a single download once started, ms. */
export const MAX_REQUEST_MS = 120_000;

interface StallTimeoutOptions {
  /** Longest pause without a byte on any download, ms. Defaults to `STALL_MS`. */
  readonly stallMs?: number;
  /** Longest duration of a single download once started, ms. Defaults to `MAX_REQUEST_MS`. */
  readonly maxMs?: number;
}

/** The downloads of one connection. */
export function createStallTimeout(options: StallTimeoutOptions = {}) {
  const stallMs = options.stallMs ?? STALL_MS;
  const maxMs = options.maxMs ?? MAX_REQUEST_MS;
  let active = 0;
  let byteRecent = false;
  let byteTimer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Set<() => void>();

  const clearByteTimer = (): void => {
    clearTimeout(byteTimer);
    byteTimer = undefined;
    byteRecent = false;
  };

  const markByte = (): void => {
    byteRecent = true;
    clearTimeout(byteTimer);
    byteTimer = setTimeout(() => {
      byteTimer = undefined;
      byteRecent = false;
      for (const abort of [...stalled]) abort();
      stalled.clear();
    }, stallMs);
  };

  return (outside: typeof fetch): typeof fetch =>
    async (input, init = {}) => {
      const stall = new AbortController();
      const callerSignal = init.signal ?? (input instanceof Request ? input.signal : undefined);
      const signal = callerSignal ? AbortSignal.any([callerSignal, stall.signal]) : stall.signal;
      active++;
      let stopped = false;
      let streamAbort = (): void => {};
      const abortStall = (): void => {
        stall.abort(new DOMException('Download stalled', 'TimeoutError'));
      };
      const timer = setTimeout(() => {
        if (byteRecent) stalled.add(abortStall);
        else abortStall();
      }, stallMs);
      const maxTimer =
        maxMs < Infinity
          ? setTimeout(() => stall.abort(new DOMException('Download timed out', 'TimeoutError')), maxMs)
          : undefined;
      const stopTimer = (): void => {
        if (stopped) return;
        stopped = true;
        clearTimeout(timer);
        clearTimeout(maxTimer);
        stalled.delete(abortStall);
        signal.removeEventListener('abort', onAbort);
        if (--active === 0) {
          clearByteTimer();
          stalled.clear();
        }
      };
      const onAbort = (): void => {
        stopTimer();
        streamAbort();
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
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
                if (value.byteLength > 0) markByte();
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
      }, { highWaterMark: 0 });
      const response = new Response(body, answer);
      if (answer.url) Object.defineProperty(response, 'url', { value: answer.url });
      if (answer.redirected) Object.defineProperty(response, 'redirected', { value: true });
      return response;
    };
}
