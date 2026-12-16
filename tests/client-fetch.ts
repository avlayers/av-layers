/** Fresh fake `fetch` pieces for client tests. Every call returns new objects, so no scheduler budget or stream state leaks between tests. */
import { vi } from 'vitest';

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;

/** A `vi.fn` fetch that answers each call through `route(url, init)` without adding a microtask. */
export const fakeFetch = (route: Route) =>
  vi.fn<typeof fetch>((input, init) => Promise.resolve(route(input instanceof Request ? input.url : String(input), init)));

/** A `vi.fn` fetch that answers calls with `responses` in order. */
export const fetchInOrder = (responses: readonly Response[]) => {
  let index = 0;
  return vi.fn<typeof fetch>(() => Promise.resolve(responses[index++]!));
};

/** A JSON response: strings and streams pass through, anything else is serialized. */
export const jsonResponse = (body: unknown, init: ResponseInit & { headers?: Record<string, string> } = {}) =>
  new Response(typeof body === 'string' || body instanceof ReadableStream ? body : JSON.stringify(body), { ...init, headers: { 'content-type': 'application/json', ...init.headers } });

export const bytesResponse = (bytes: Uint8Array, headers: Record<string, string> = {}) =>
  new Response(Uint8Array.from(bytes), { headers: { 'content-type': 'application/octet-stream', ...headers } });

/** A fetch result that rejects with the request signal's reason once it aborts. */
export const untilAbort = (init?: RequestInit) => new Promise<Response>((_resolve, reject) =>
  init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }));

/** A response whose body the test feeds through `stream`; `cancel` records body cancellation. */
export function streamResponse(init?: ResponseInit) {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const response = new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; }, cancel }), init);
  return { response, stream, cancel };
}

/** A response whose body cancellation stays pending until `release()`. */
export function slowCancelResponse(init?: ResponseInit) {
  let release!: () => void;
  const cancel = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
  return { response: new Response(new ReadableStream<Uint8Array>({ cancel }), init), cancel, release: () => release?.() };
}

/** A promise with its settlers. */
export function deferred<T = void>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}
