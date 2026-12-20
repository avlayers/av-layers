import { BUILD_ID_PATTERN, MAX_RETAINED_BUILDS, MODEL_ID_PATTERN } from '@av/contracts/format';
import { retryDelayMs } from '@av/client/retry';
import { packTileUnder } from '../features/map/dem';
import { DEVICE_HEADER, deviceMiss } from '../platform/discovery';
import { ASSET_CACHE, assetKey, buildCache, keptUntil, readPacks, readPoint, readTiles, REVALIDATE_HEADER, selectHeldBuilds, updateWithdrawals, withdrawHeld, type PackBuild, type PackStore, type PointRoute } from '../features/packs/pack-store';

/** What an API URL asks for, as far as held builds are concerned. */
type Target =
  | { readonly type: 'tiles'; readonly model: string; readonly buildId: string; readonly frame: string; readonly kind: string; readonly first: number; readonly last: number }
  | { readonly type: 'point'; readonly model: string; readonly buildId: string; readonly route: PointRoute; readonly lat: number; readonly lon: number; readonly frames: readonly string[]; readonly layers: readonly string[] }
  | { readonly type: 'build'; readonly model: string; readonly buildId: string }
  | { readonly type: 'latest'; readonly model: string }
  | { readonly type: 'catalog'; readonly model?: never };

const MODEL = /^\/v1\/models\/([^/]+)\/(latest|runs\/([^/]+)(?:\/(.+))?)$/, TILES = /^data\/([^/]+)\/([a-z0-9-]+)\/(\d+)(?:-(\d+))?$/, dec = decodeURIComponent;

const tileReply = (bytes: Uint8Array): Response =>
  new Response(bytes as BodyInit, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length), [DEVICE_HEADER]: '1' } });

const markDevice = (response: Response): Response => {
  if (response.headers.has(DEVICE_HEADER)) return response;
  const headers = new Headers(response.headers);
  headers.set(DEVICE_HEADER, '1');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

function target(url: URL): Target | null {
  if (url.pathname === '/v1/catalog') return { type: 'catalog' };
  const match = MODEL.exec(url.pathname);
  if (!match) return null;
  const model = dec(match[1]!);
  if (match[2] === 'latest') return { type: 'latest', model };
  const buildId = dec(match[3]!), rest = match[4];
  if (rest === 'sample' || rest === 'profile') {
    const q = url.searchParams, lat = Number(q.get('lat')), lon = Number(q.get('lon')), frames = q.get('frame'), layers = q.get('layers');
    // `frame=all` and a request without its point are not stored that way: the cache or the network answers.
    if (frames && frames !== 'all' && layers && Number.isFinite(lat) && Number.isFinite(lon)) return { type: 'point', model, buildId, route: rest, lat, lon, frames: frames.split(','), layers: layers.split(',') };
  }
  const tiles = rest ? TILES.exec(rest) : null;
  if (!tiles) return { type: 'build', model, buildId };
  const first = +tiles[3]!, last = tiles[4] === undefined ? first : +tiles[4];
  return last < first ? null : { type: 'tiles', model, buildId, frame: dec(tiles[1]!), kind: tiles[2]!, first, last };
}

/** Reads `response` as UTF-8 text, cancelling the stream if `signal` aborts before it finishes. */
function readText(response: Response, signal: AbortSignal): Promise<string> {
  let bytes = 0;
  const bounded = new TransformStream<Uint8Array, Uint8Array>({
    transform(value, controller) {
      if ((bytes += value.length) > 1024 * 1024) throw new RangeError();
      controller.enqueue(value);
    }
  });
  return new Response(response.body?.pipeThrough(bounded, { signal })).text();
}

/** A stored discovery copy, marked so the page knows the API did not give it. */
const fromDevice = (body: unknown): Response =>
  Response.json(body, { headers: { 'cache-control': 'no-store', [DEVICE_HEADER]: '1', 'access-control-expose-headers': DEVICE_HEADER } });

/** How long discovery waits for the network before the stored copy answers, and how long one failure of a host answers for. */
const DISCOVERY_WAIT_MS = 3_000, NETWORK_DOWN_MS = 30_000;
/** The wait while the run served is one still downloading: longer, since its listing may be an older run's, and shorter than the app's own 15 s limit so the stored copy still answers a weak signal. */
const BEGUN_WAIT_MS = 10_000;

interface HeldResponder {
  /** Whether `respond` may answer `url`. False costs nothing: the request goes to the network untouched. */
  handles(url: URL): boolean;
  respond(request: Request, url: URL): Promise<Response>;
  /** Whether a pack may hold the basemap, terrain or launch file `url`, or holds the terrain under it; false sends the request to the network untouched. */
  holdsAsset(url: string): boolean;
  /** A stored pack file when there is one, the network otherwise; over a held terrain tile, a 404 when the network fails. */
  asset(request: Request): Promise<Response>;
  /** Re-reads the registry after a pack changed. */
  refresh(): Promise<unknown>;
}

/**
 * Answers API requests for builds held on the device (features/packs/pack-store.ts) with the
 * bytes the API sent: map chunks joined from stored chunks, other resources from the build's
 * cache. What a held build lacks goes to the network as without a worker, and gets the API's 404
 * when the network fails. `/v1/catalog` and a model's `latest` come from the network; the stored
 * copies answer when it fails, errors or takes longer than `DISCOVERY_WAIT_MS`.
 */
export function createHeldResponder(deps: { store: () => Promise<PackStore>; caches: Pick<CacheStorage, 'open'>; fetch: typeof fetch; now?: () => number; channel?: BroadcastChannel }): HeldResponder {
  const now = deps.now ?? Date.now;
  type Held = ReturnType<typeof selectHeldBuilds>;
  let held: Held | null = null, nextExpiry = Infinity;
  /** Hosts that failed lately, and until when their stored copies answer first. */
  const down = new Map<string, number>();
  // A refresh may already have read the registry when discovery withdraws a run.
  let blocked: Map<string, number>;
  /** Stored map files by `assetKey`, each with the address it is stored under: a build before keys stored tiles under their dated one. */
  let assets: Map<string, string> | null = null;
  const expiryOf = (build: PackBuild): number => build.held ? keptUntil(build) : build.throughMs;
  const track = (packs: Held['packs'], at = now()): Held => {
    held = selectHeldBuilds(packs, at, blocked);
    nextExpiry = Math.min(...Array.from(held.latest.values(), expiryOf));
    return held;
  };
  const current = (at = now()): typeof held => (held && at >= nextExpiry ? track(held.packs, at) : held);
  // A full device can still reach the API. Keep withdrawals until their transaction commits.
  const pending = new Map<string, number>();
  async function persist(withdrawals?: readonly string[]) {
    const ids = [...updateWithdrawals(pending, now(), withdrawals).keys()];
    if (!ids.length) return;
    try {
      if (await withdrawHeld(await deps.store(), now(), ids)) deps.channel?.postMessage('changed');
      for (const id of ids) pending.delete(id);
    } catch { /* retry on refresh or discovery */ }
  }
  // The latest call wins, whichever read finishes first.
  const load = async () => {
    const turn = blocked = new Map(updateWithdrawals(pending, now()));
    const db = await deps.store(), [packs, keys] = await Promise.all([readPacks(db), deps.caches.open(ASSET_CACHE).then(cache => cache.keys()), persist()]);
    // The map is held apart from the forecasts: an area whose runs have all expired still draws what it stored of its map.
    if (turn === blocked) { track(packs); assets = new Map(packs.length ? keys.map(key => [assetKey(key.url), key.url]) : []); }
  };
  let loading: Promise<unknown> = load().catch(() => { track([]); assets = new Map(); });

  const heldUnder = (url: string): boolean => { const under = packTileUnder(url); return under !== undefined && assets!.has(under); };
  const activeBuild = (state: Held, item: Extract<Target, { buildId: string }>, at: number): PackBuild | undefined => {
    const build = state.builds.get(item.buildId);
    return build?.model === item.model && expiryOf(build) > at ? build : undefined;
  };

  /** Apply a rollback only to the model that owns the displaced runs. */
  async function discover(body: object, model?: string) {
    type Row = { model: string; latestBuildId: string; rolledBackFrom?: string[]; available?: boolean; retained?: { buildId: string }[] };
    const { models, pointer, manifest } = body as { models?: Row[]; pointer?: Row; manifest?: { model: string; buildId: string } };
    const rows = !model ? models : pointer?.model === model && manifest?.model === model
      && manifest.buildId === pointer.latestBuildId && Array.isArray(pointer.retained)
      && pointer.retained.some(entry => entry?.buildId === pointer.latestBuildId) ? [pointer] : [];
    if (!Array.isArray(rows)) return;
    const valid = (id: unknown) => typeof id === 'string' && BUILD_ID_PATTERN.test(id) && !id.includes('..');
    const ids = rows.flatMap(row => {
      const list = row?.rolledBackFrom;
      if (!Array.isArray(list) || list.length > MAX_RETAINED_BUILDS || (!model && row.available !== true)
        || typeof row.model !== 'string' || !MODEL_ID_PATTERN.test(row.model)
        || !valid(row.latestBuildId) || list.includes(row.latestBuildId) || !list.every(valid)) return [];
      // A sync may still be planning a displaced run, or have registered it before its refresh arrives.
      return list.filter(id => !held!.packs.some(p => p.builds.some(b => b.buildId === id && b.model !== row.model)));
    });
    if (ids.length) {
      updateWithdrawals(blocked, now(), ids);
      track(held!.packs);
    }
    await persist(ids);
  }

  /**
   * `request` from the network within `wait`; `stored` when it fails, takes longer, answers 429 or 5xx
   * (or any non-2xx when `okOnly`), or its host failed within the last `NETWORK_DOWN_MS` (or `Retry-After` on 429).
   * When `discovery` is set, 2xx bodies are buffered and validated as a JSON object before the timeout is cleared.
   * A timeout marks the host down when `downOnTimeout`.
   */
  async function network(
    request: Request,
    stored: () => Promise<Response>,
    { wait = DISCOVERY_WAIT_MS, okOnly, downOnTimeout = wait > DISCOVERY_WAIT_MS, discovery }: {
      wait?: number; okOnly?: boolean; downOnTimeout?: boolean; discovery?: Extract<Target, { type: 'catalog' | 'latest' }>;
    } = {}
  ): Promise<Response> {
    request.signal.throwIfAborted();
    const host = new URL(request.url).origin;
    if (now() < (down.get(host) ?? 0)) return stored();
    const deadline = new AbortController(), timer = setTimeout(() => deadline.abort(), wait);
    const signal = AbortSignal.any([request.signal, deadline.signal]);
    try {
      const response = await deps.fetch(request, { signal });
      if (response.status === 429 || (okOnly ? !response.ok : response.status >= 500)) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 429) {
          const at = now(), retry = retryDelayMs(response.headers.get('retry-after'), 0, at);
          down.set(host, Math.max(down.get(host) ?? 0, at + (retry || NETWORK_DOWN_MS)));
        }
      } else {
        down.delete(host);
        if (discovery && response.ok) {
          const text = await readText(response, signal);
          const parsed: unknown = JSON.parse(text);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError();
          await discover(parsed, discovery.model);
          request.signal.throwIfAborted();
          const headers = new Headers(response.headers);
          headers.delete('content-encoding');
          headers.delete('content-length');
          return new Response(text, { status: response.status, statusText: response.statusText, headers });
        }
        return response;
      }
    } catch {
      request.signal.throwIfAborted();
      // A long wait, or a terrain stall, is paid once: after it the stored copies answer first for a while, as after a failure.
      if (!deadline.signal.aborted || downOnTimeout) down.set(host, Math.max(down.get(host) ?? 0, now() + NETWORK_DOWN_MS));
    } finally { clearTimeout(timer); }
    return stored();
  }

  const openBuild = (build: PackBuild) => deps.caches.open(buildCache(build.buildId));
  const cached = async (build: PackBuild, url: URL): Promise<Response | undefined> => {
    const cache = await openBuild(build), hit = await cache.match(url.href, { ignoreVary: true });
    if (hit) return hit;
    const run = MODEL.exec(url.pathname);
    if (run?.[3] && !run[4] && keptUntil(build) > now()) {
      const stored = await cache.match(`${url.origin}/v1/models/${encodeURIComponent(build.model)}/latest?expand=manifest`, { ignoreVary: true });
      if (stored?.ok) return heldLatest(stored, build, true);
    }
    return undefined;
  };

  const legacyRoutePack = async (build: PackBuild, url: URL): Promise<Response | undefined> => {
    if (!url.pathname.endsWith('/route-pack') || url.searchParams.get('version') !== '2') return undefined;
    const legacy = new URL(url); legacy.searchParams.delete('version');
    return (await openBuild(build)).match(legacy.href, { ignoreVary: true });
  };

  /** The stored `latest` with the run's expiry moved to its last stored hour, which the app checks before drawing. */
  async function heldLatest(response: Response | undefined, build: PackBuild, manifestOnly = false): Promise<Response> {
    if (!response?.ok) return response ?? deviceMiss();
    const body = await response.json() as { pointer: { latestBuildId: string; retained: Array<{ buildId: string; expiresAt: string }>; rolledBackFrom?: unknown }; manifest: { buildId: string; expiresAt: string } };
    if (body.manifest?.buildId !== build.buildId || body.pointer?.latestBuildId !== build.buildId) return deviceMiss();
    const expiresAt = body.manifest.expiresAt = new Date(keptUntil(build)).toISOString();
    if (manifestOnly) return fromDevice(body.manifest);
    delete body.pointer.rolledBackFrom;
    for (const entry of body.pointer.retained) if (entry.buildId === build.buildId) entry.expiresAt = expiresAt;
    return fromDevice(body);
  }

  async function catalog(): Promise<Response> {
    const text = await (await deps.store()).get('meta', 'catalog');
    if (text === undefined) return deviceMiss();
    const state = current()!, body = JSON.parse(text) as { models: Array<{ model: string }> };
    // Only models with a held run, each naming that run: it is available here whatever the API said of the model when the catalog was stored.
    const models = body.models.flatMap(entry => {
      const build = state.latest.get(entry.model);
      // The stored entry's freshness, error and rollback provenance describe the run the API had, which may be another.
      return build ? [{ ...entry, freshness: undefined, error: undefined, rolledBackFrom: undefined, available: true, latestBuildId: build.buildId, cycle: build.cycle, expiresAt: new Date(keptUntil(build)).toISOString() }] : [];
    });
    return fromDevice({ ...body, models });
  }

  return {
    handles(url) {
      const at = now(), state = current(at), item = target(url);
      if (!state || !item) return !!item;
      if ('buildId' in item) return activeBuild(state, item, at) !== undefined;
      return pending.size > 0 || (item.model ? state.latest.has(item.model) : state.latest.size > 0);
    },
    async respond(request, url) {
      await loading;
      const item = target(url), at = now(), state = current(at)!;
      if (item?.type === 'catalog' && state.latest.size > 0) {
        return network(request, catalog, { wait: [...state.latest.values()].every(build => build.held) ? undefined : BEGUN_WAIT_MS, discovery: item });
      }
      if (item?.type === 'latest') {
        const build = state.latest.get(item.model);
        if (build) return network(request, async () => {
          const live = current()!.latest.get(item.model);
          return live ? heldLatest(await cached(live, url), live) : deviceMiss();
        }, { wait: build.held ? undefined : BEGUN_WAIT_MS, discovery: item });
      }
      const build = item && 'buildId' in item ? activeBuild(state, item, at) : undefined;
      // After the last run is withdrawn, discovery still retries its outstanding write.
      if (!build || !item) { await persist(); return deps.fetch(request); }
      // A stored copy that cannot be read is a miss: the network answers.
      try {
        if (item.type === 'tiles') {
          const bytes = await readTiles(await deps.store(), item.buildId, item.frame, item.kind, item.first, item.last);
          if (bytes) return tileReply(bytes);
        } else if (item.type === 'point') {
          const body = await readPoint(await deps.store(), item.buildId, item.route, item, item.frames, item.layers);
          if (body) return new Response(body, { headers: { 'content-type': 'application/json', [DEVICE_HEADER]: '1' } });
        } else {
          const hit = await cached(build, url);
          if (hit) return markDevice(hit);
          const legacy = await legacyRoutePack(build, url);
          if (legacy) return network(request, async () => markDevice(legacy), { okOnly: true });
        }
      } catch { /* fall through */ }
      // What the device lacks is the network's to answer, however slowly; its failure reads as the API's 404, which the loaders draw as no data.
      try { return await deps.fetch(request); }
      catch (error) { if (request.signal.aborted) throw error; return deviceMiss(); }
    },
    holdsAsset: url => !assets || assets.has(assetKey(url)) || heldUnder(url),
    async asset(request) {
      await loading;
      const stored = assets!.get(assetKey(request.url)), hit = stored ? await (await deps.caches.open(ASSET_CACHE)).match(stored, { ignoreVary: true }).catch(() => undefined) : undefined;
      // Terrain over a held tile reads as missing when the network fails or stalls, so the map climbs to the held one;
      // a stall marks the host down, or each finer zoom pays the wait in turn.
      if (!hit) return heldUnder(request.url) ? network(request, async () => new Response(null, { status: 404 }), { downOnTimeout: true }) : deps.fetch(request);
      return hit.headers.has(REVALIDATE_HEADER) ? network(request, async () => hit) : hit;
    },
    refresh: () => loading = load().catch(() => {})
  };
}
