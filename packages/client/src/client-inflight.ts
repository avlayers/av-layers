export interface InFlightTask<T> {
  readonly promise: Promise<T>;
  readonly controller: AbortController;
  waiters: number;
}

/** One read per key. A cancelled waiter leaves the read running for its other callers. */
export function coalescedFetch<T>(
  inFlight: Map<string, InFlightTask<T>>,
  key: string,
  run: (controller: AbortController) => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  let task = inFlight.get(key);
  if (!task || task.controller.signal.aborted) {
    const controller = new AbortController();
    const promise = run(controller).finally(() => {
      if (inFlight.get(key) === created) inFlight.delete(key);
    });
    const created = { controller, promise, waiters: 0 };
    inFlight.set(key, task = created);
  }
  const shared = task;
  shared.waiters++;
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      if (--shared.waiters === 0 && inFlight.get(key) === shared) {
        inFlight.delete(key);
        shared.controller.abort(signal.reason);
      }
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    shared.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
