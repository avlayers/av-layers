/** Fake Worker bindings, requests and R2 objects for API tests. Every call returns fresh objects. */
import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import { parseWindFrame, windFrameLayout } from '@av/contracts/wind-data';
import type { createApp } from '../src/index';
import type { RequestMetrics } from '../src/resources';
import { pointerCopyResponse } from '../src/pointer-copy';

type App = ReturnType<typeof createApp>;
type Limit = (options: { key: string }) => Promise<{ success: boolean }>;
type ApiBindings = Parameters<App['fetch']>[1];

export const encodeJson = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
export const sha256Hex = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
/** A one-chunk body stream. */
export const bodyOf = (bytes: Uint8Array) => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } });

/** A whole R2 object body for `bytes`, or null when absent. */
export const r2Object = (bytes: Uint8Array | undefined) => bytes ? { size: bytes.length, body: bodyOf(bytes) } : null;

/** Stores a fixture's edited manifest under its build key. */
export const storeManifest = ({ objects, manifest }: { objects: Map<string, Uint8Array>; manifest: { model: string; buildId: string } }) =>
  objects.set(`builds/${manifest.model}/${manifest.buildId}/manifest.json`, encodeJson(manifest));

type Published = { objects: Map<string, Uint8Array>; shardSha: Map<string, string>; manifest: { model: string; buildId: string; cycle: string; expiresAt: string } };
/** Stores a build's map-data root over its stored frames, with the layout they share; returns the root's reference. */
export function storeMapData({ objects, shardSha, manifest: { model, buildId } }: Pick<Published, 'objects' | 'shardSha'> & { manifest: { model: string; buildId: string } }, frames: { id: string; sha256: string; bytes: number }[]) {
  const prefix = `builds/${model}/${buildId}`;
  const put = (key: string, bytes: Uint8Array) => {
    const sha256 = sha256Hex(bytes);
    objects.set(key, bytes); shardSha.set(key, sha256);
    return { sha256, bytes: bytes.byteLength };
  };
  const layout = put(`${prefix}/map-data/layout.json`, encodeJson(windFrameLayout(parseWindFrame(objects.get(`${prefix}/map-data/${frames[0]!.id}.json`)!))));
  return put(`${prefix}/map-data.json`, encodeJson({ version: 1, model, buildId, frames, layout }));
}
/** Copies `earlier` builds' objects into `target` and points its catalog at all of them, in order, with `target` latest. */
export function retainBuilds(target: Published, earlier: Published[]) {
  for (const fixture of earlier) {
    for (const [key, value] of fixture.objects) if (!key.startsWith('catalog/')) target.objects.set(key, value);
    for (const [key, value] of fixture.shardSha) target.shardSha.set(key, value);
  }
  const { model, buildId } = target.manifest;
  target.objects.set(`catalog/${model}/latest.json`, encodeJson({ version: 1, model, latestBuildId: buildId,
    retained: [...earlier, target].map(({ manifest }) => ({ buildId: manifest.buildId, cycle: manifest.cycle, expiresAt: manifest.expiresAt,
      manifestKey: `builds/${model}/${manifest.buildId}/manifest.json` })) }));
}

/** `product` with its east bound moved 1° west, which no retained build admits. */
export const narrowBounds = <P extends { bounds: readonly [number, number, number, number] }>(product: P): P =>
  ({ ...product, bounds: [product.bounds[0], product.bounds[1], product.bounds[2] - 1, product.bounds[3]] });

/** Zeroed per-request cost counters. */
export const requestMetrics = (): RequestMetrics => ({ r2Reads: 0, r2Bytes: 0, cacheHits: 0, coalesced: 0 });

/** A rate limiter spy that answers every call with `success`. */
export const limiter = (success = true) => ({ limit: vi.fn<Limit>(async () => ({ success })) });

/** Worker bindings over `bucket` with an admitting sample limiter. */
export const workerEnv = (bucket: unknown, extra: Partial<ApiBindings> = {}): ApiBindings =>
  ({ BUCKET: bucket as R2Bucket, SAMPLE_RATE_LIMITER: limiter(), ...extra });

/**
 * `PointerCopy` over `bucket` behind one data center's Workers Cache: a 200 is kept for its `max-age`, anything else is not.
 * `fetch` counts the loopback calls.
 */
export function pointerCopies(bucket: R2Bucket) {
  const kept = new Map<string, { until: number; response: Response }>();
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    const hit = kept.get(pathname);
    if (hit && hit.until > Date.now()) return hit.response.clone();
    const response = await pointerCopyResponse(bucket, pathname);
    const maxAge = /max-age=(\d+)/.exec(response.headers.get('cloudflare-cdn-cache-control') ?? '')?.[1];
    if (response.status === 200 && maxAge) kept.set(pathname, { until: Date.now() + Number(maxAge) * 1000, response: response.clone() });
    return response;
  });
  return { fetch } as unknown as Fetcher & { fetch: typeof fetch };
}

/** A `waitUntil` context whose background work `settle()` awaits, with the shared pointer copies of `copies` if given. */
export function waitContext(copies?: Fetcher) {
  const owners: Promise<unknown>[] = [];
  const ctx = { waitUntil(promise: Promise<unknown>) { owners.push(promise); }, passThroughOnException() {}, props: {},
    ...(copies ? { exports: { PointerCopy: copies } } : {}) };
  return { ctx, owners, settle: async () => { while (owners.length) await Promise.all(owners.splice(0)); } };
}

/** A request to the API from client `ip` (omitted when null) unless the caller sets cf-connecting-ip. */
export function apiRequest(path: string, init: RequestInit = {}, { origin = 'https://api.test', ip = '192.0.2.1' as string | null } = {}) {
  const headers = new Headers(init.headers);
  if (ip && !headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', ip);
  return new Request(`${origin}${path}`, { ...init, headers });
}

/** Fetches `path` from `app` with `env`, then settles the background work it queued. */
export async function fetchApi(app: App, path: string, env: ApiBindings,
  { init, origin, ip, ctx = waitContext() }: { init?: RequestInit; origin?: string; ip?: string | null; ctx?: ReturnType<typeof waitContext> } = {}) {
  const response = await app.fetch(apiRequest(path, init, { origin, ip }), env, ctx.ctx);
  await ctx.settle();
  return response;
}

/** Resolves when `open()` is called; `release()` frees a gate the test awaits elsewhere. */
export function gate() {
  let open!: () => void, release!: () => void;
  const opened = new Promise<void>(resolve => { open = resolve; }), released = new Promise<void>(resolve => { release = resolve; });
  return { opened, open, released, release };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each fixture spy has its own object shape
type Get = (key: string, options?: { range?: { offset: number; length: number } }) => Promise<any>;

/** Wraps a fixture's `get` spy: `wrap(object, key, options, original)` may replace any object it returns. */
export function wrapGet<F extends Get>(get: { getMockImplementation(): F | undefined; mockImplementation(fn: F): unknown },
  wrap: (object: Awaited<ReturnType<F>>, key: string, options: Parameters<F>[1], original: F) => unknown) {
  const original = get.getMockImplementation()!;
  get.mockImplementation((async (key, options) => wrap(await original(key, options), key, options, original)) as F);
  return original;
}

/** Range reads recorded by a fixture's `get` spy. */
export const rangeCalls = <T extends [string, { range?: unknown }?]>(get: { mock: { calls: T[] } }) =>
  get.mock.calls.filter(([, options]) => options?.range);

interface CachedEntry { bytes: Uint8Array; status: number; headers: Headers; until: number }
const isInternal = (request: Request) => new URL(request.url).pathname.startsWith('/__av-storage/');
/**
 * Cache API fake. As workerd does, an entry expires `s-maxage`, else `max-age`, seconds after its `date` (or the put)
 * and `no-store` is not kept. Storage-cache entries (`/__av-storage/`) live in `internal`; `matches` and `puts`
 * count the others.
 */
export class MemoryCache {
  entries = new Map<string, CachedEntry>();
  internal = new Map<string, CachedEntry>();
  matches = 0;
  puts = 0;
  async match(request: Request): Promise<Response | undefined> {
    if (!isInternal(request)) this.matches++;
    const entry = (isInternal(request) ? this.internal : this.entries).get(request.url);
    return entry && entry.until > Date.now() ? new Response(entry.bytes.slice(), { status: entry.status, headers: entry.headers }) : undefined;
  }
  async put(request: Request, response: Response): Promise<void> {
    if (!isInternal(request)) this.puts++;
    const control = response.headers.get('cache-control') ?? '', bytes = new Uint8Array(await response.arrayBuffer());
    if (/no-store/.test(control)) return;
    const seconds = /s-maxage=(\d+)/.exec(control)?.[1] ?? /max-age=(\d+)/.exec(control)?.[1];
    const until = seconds === undefined ? Infinity : Date.parse(response.headers.get('date') ?? new Date().toUTCString()) + Number(seconds) * 1000;
    (isInternal(request) ? this.internal : this.entries).set(request.url, { bytes, status: response.status, headers: new Headers(response.headers), until });
  }
  async delete(request: Request): Promise<boolean> {
    return (isInternal(request) ? this.internal : this.entries).delete(request.url);
  }
}
