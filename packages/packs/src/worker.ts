import { TILE_FORMAT } from '@av/contracts/airspace';
import { apiOriginAliases, latestManifestPath, legacyRoutePackUrls } from '@av/contracts/paths';
import { expireDecisions, latestPointer, mergeDecision, rollbackDecisions, type Decisions, type Rollback } from '@av/client/rollback';
import { retryDelayMs } from '@av/client/retry';
import { packTileUnder } from './sources';
import { DEVICE_HEADER, deviceMiss } from './reply';
import { ASSET_CACHE, assetKey, buildCache, keptUntil, boundDecisions, readPoint, readTiles, REVALIDATE_HEADER, selectHeldBuilds, withdrawHeld, type Pack, type PackBuild, type PackStore, type PointRoute } from './store';

/** What an API URL asks for, as far as held builds are concerned. */
type Target =
  | { readonly type: 'tiles'; readonly model: string; readonly buildId: string; readonly frame: string; readonly kind: string; readonly first: number; readonly last: number }
  | { readonly type: 'point'; readonly model: string; readonly buildId: string; readonly route: PointRoute; readonly lat: number; readonly lon: number; readonly frames: readonly string[]; readonly layers: readonly string[] }
  | { readonly type: 'build' | 'run'; readonly model: string; readonly buildId: string }
  | Discovery;

type Discovery = { readonly type: 'catalog'; readonly model?: never } | { readonly type: 'latest'; readonly model: string };

const MODEL = /^\/v1\/models\/([^/]+)\/(latest|runs\/([^/]+)(?:\/(.+))?)$/, TILES = /^data\/([^/]+)\/([a-z0-9-]+)\/(\d+)(?:-(\d+))?$/, dec = decodeURIComponent;
const VERSIONED_ASSET = /^(https?:\/\/[^/?#]+\/(sites|airspace)\/)([^/?#]+)\/([^?#]+)$/;
const versionlessAsset = (url: string) => {
  const match = VERSIONED_ASSET.exec(url);
  return match ? { key: match[1]! + match[4]!, kind: match[2]!, version: match[3]! } : null;
};

const heldExpiry = (build: PackBuild) => new Date(keptUntil(build)).toISOString();
async function matchPack(cache: Cache, url: string): Promise<Response | undefined> {
  for (const candidate of apiOriginAliases(url)) {
    const hit = await cache.match(candidate, { ignoreVary: true });
    if (hit) return hit;
  }
  return undefined;
}

const deviceReply = (body: string | Uint8Array): Response =>
  new Response(body as BodyInit, { headers: typeof body === 'string'
    ? { 'content-type': 'application/json', [DEVICE_HEADER]: '1' }
    : { 'content-type': 'application/octet-stream', 'content-length': String(body.length), [DEVICE_HEADER]: '1' } });

const markDevice = (response: Response): Response => {
  if (response.headers.get('x-av-enc') === 'deflate-raw') {
    return new Response(response.body!.pipeThrough(new DecompressionStream('deflate-raw')), {
      status: 200,
      headers: { 'content-type': 'application/octet-stream', [DEVICE_HEADER]: '1' }
    });
  }
  if (response.headers.has(DEVICE_HEADER)) return response;
  const marked = new Response(response.body, response);
  marked.headers.set(DEVICE_HEADER, '1');
  return marked;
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
  if (!tiles) return { type: rest ? 'build' : 'run', model, buildId };
  const first = +tiles[3]!, last = tiles[4] === undefined ? first : +tiles[4];
  return last < first ? null : { type: 'tiles', model, buildId, frame: dec(tiles[1]!), kind: tiles[2]!, first, last };
}

/** Reads `response` as UTF-8 text, cancelling the stream if `signal` aborts before it finishes. */
export function readText(response: Response, signal: AbortSignal, limit = 1024 * 1024): Promise<string> {
  let bytes = 0;
  const bounded = new TransformStream<Uint8Array, Uint8Array>({
    transform(value, controller) {
      if ((bytes += value.length) > limit) throw new RangeError();
      controller.enqueue(value);
    }
  });
  return new Response(response.body?.pipeThrough(bounded, { signal })).text();
}

/** Fetch decodes the wire representation before the worker reads it. */
export function decodedResponse(text: string, response: Response): Response {
  const page = new Response(text, response);
  page.headers.delete('content-encoding');
  page.headers.delete('content-length');
  return page;
}

/** A stored discovery copy, marked so the page knows the API did not give it. */
const fromDevice = (body: unknown): Response =>
  Response.json(body, { headers: { 'cache-control': 'no-store', [DEVICE_HEADER]: '1', 'access-control-expose-headers': DEVICE_HEADER } });

/** How long discovery waits for the network before the stored copy answers, and how long one failure of a host answers for. */
const DISCOVERY_WAIT_MS = 3_000, NETWORK_DOWN_MS = 30_000;
/** The wait while the run served is one still downloading: longer, since its listing may be an older run's, and shorter than the app's own 15 s limit so the stored copy still answers a weak signal. */
const BEGUN_WAIT_MS = 10_000;
/** How long an unheld request of a run whose discovery came from the device waits for response headers before answering missing. */
const PATIENCE_MS = 1_500;
const DEVICE_RUNS_KEY = 'device-runs';

const parseDeviceRuns = (text: string | undefined): string[] => {
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
};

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
 * Answers API requests for builds held on the device (store.ts) with the
 * bytes the API sent: map chunks joined from stored chunks, other resources from the build's
 * cache. What a held build lacks goes to the network as without a worker, and gets the API's 404
 * when the network fails. `/v1/catalog` and a model's `latest` come from the network; the stored
 * copies answer when it fails, errors or takes longer than `DISCOVERY_WAIT_MS`.
 */
export function createHeldResponder(deps: { store: () => Promise<PackStore>; caches: Pick<CacheStorage, 'open'>; fetch: typeof fetch; now?: () => number; channel?: BroadcastChannel }): HeldResponder {
  const { caches, channel, fetch, now = Date.now, store } = deps;
  const openAssets = () => caches.open(ASSET_CACHE);
  type Held = ReturnType<typeof selectHeldBuilds<Pack>>;
  let held = selectHeldBuilds<Pack>([], now()), nextExpiry = Infinity;
  /** Hosts that failed lately, and until when their stored copies answer first. */
  const down = new Map<string, number>();
  /** Runs whose latest discovery was answered from the device, persisted across worker restarts. */
  const deviceRuns = new Set<string>();
  let deviceRunsLoaded = false, persistedDeviceRuns = '';
  const saveDeviceRuns = async () => {
    const next = JSON.stringify([...deviceRuns].sort());
    if (next === persistedDeviceRuns) return;
    persistedDeviceRuns = next;
    try {
      const db = await store();
      if (deviceRuns.size) await db.put('meta', next, DEVICE_RUNS_KEY);
      else await db.delete('meta', DEVICE_RUNS_KEY);
    } catch { /* ignore storage errors */ }
  };
  const backoff = (host: string, until: number) => down.set(host, Math.max(down.get(host) ?? 0, until));
  let decisions: Decisions = new Map();
  const pending: Decisions = new Map();
  /** Stored map files by `assetKey`, each with the address it is stored under: a build before keys stored tiles under their dated one. */
  const assets = new Map<string, string>();
  /** Held `/sites/<version>/` and `/airspace/<tag>/` files keyed without their version, for offline fallback after a shell update. */
  const fallbackAssets = new Map<string, string>();
  let turn = 0, registry: Promise<void> | undefined, indexing: Promise<void> | undefined;
  const expiryOf = (build: PackBuild): number => build.held ? keptUntil(build) : build.throughMs;
  const track = (packs: Held['packs'], at = now()): Held => {
    const blocked = new Set<string>();
    for (const [id, d] of decisions) if (id !== d[4]) blocked.add(id);
    held = selectHeldBuilds(packs, at, blocked);
    let pruned = false;
    for (const id of deviceRuns) if (!held.builds.has(id)) { deviceRuns.delete(id); pruned = true; }
    if (pruned) void saveDeviceRuns();
    nextExpiry = Math.min(...Array.from(held.latest.values(), expiryOf));
    return held;
  };
  const current = (at = now()) => at >= nextExpiry ? track(held.packs, at) : held;
  // Only a committed snapshot can restore a run. A later withdrawal can arrive while this write waits.
  async function reload(refresh = false) {
    const ticket = turn;
    expireDecisions(pending, now());
    const db = await store(), sent = new Map(pending);
    if (refresh && ticket !== turn) return;
    const savedRuns = deviceRunsLoaded ? undefined : await db.get('meta', DEVICE_RUNS_KEY).catch(() => undefined);
    let snapshot;
    try {
      snapshot = await withdrawHeld(db, now(), sent.size ? [...sent.values()] : undefined);
      for (const [id, d] of sent) if (pending.get(id) === d) pending.delete(id);
    } catch {
      if (!refresh) return;
      snapshot = await withdrawHeld(db, now());
    }
    if (ticket === turn) {
      for (const id of pending.keys()) {
        const d = decisions.get(id);
        if (d && id !== d[4]) mergeDecision(snapshot.decisions, d);
      }
      if (!deviceRunsLoaded) {
        deviceRunsLoaded = true;
        for (const id of parseDeviceRuns(savedRuns)) deviceRuns.add(id);
        persistedDeviceRuns = JSON.stringify([...deviceRuns].sort());
      }
      decisions = snapshot.decisions;
      track(snapshot.packs);
    }
    if (snapshot.changed) channel?.postMessage('changed');
  }

  const listAssets = async () => (await openAssets()).keys();
  function refresh() {
    const ticket = ++turn;
    registry = reload(true).catch(() => {}).finally(() => { if (ticket === turn) registry = undefined; });
    const listing = listAssets().catch(() => undefined);
    indexing = Promise.all([registry, listing]).then(([, keys]) => {
      if (ticket !== turn) return;
      indexing = undefined;
      const files = held.packs.length ? keys : [];
      if (!files) return;
      assets.clear();
      fallbackAssets.clear();
      const siteRank = new Map<string, number>(), airspaceRank = new Map<string, number>();
      const bump = (map: Map<string, number>, key: string | undefined, rank: number) => {
        if (key) map.set(key, Math.max(map.get(key) ?? -Infinity, rank));
      };
      for (const pack of held.packs) {
        const rank = pack.checkedAt ?? pack.syncedAt ?? pack.createdAt;
        bump(siteRank, pack.siteVersion, rank);
        if (pack.airspaceFormat === TILE_FORMAT) bump(airspaceRank, pack.airspaceTag, rank);
      }
      const best = new Map<string, [number, string]>();
      for (const { url } of files) {
        assets.set(assetKey(url), url);
        const versioned = versionlessAsset(url);
        if (!versioned) continue;
        const rank = versioned.kind === 'sites' ? (siteRank.get(versioned.version) ?? -Infinity) : airspaceRank.get(versioned.version);
        if (rank === undefined) continue;
        const prev = best.get(versioned.key);
        if (!prev || rank > prev[0] || (rank === prev[0] && versioned.version > prev[1])) {
          best.set(versioned.key, [rank, versioned.version]);
          fallbackAssets.set(versioned.key, url);
        }
      }
    });
    return indexing;
  }
  refresh();

  const fallbackFor = (url: string): string | undefined => {
    const versioned = versionlessAsset(url);
    return versioned ? fallbackAssets.get(versioned.key) : undefined;
  };
  const heldUnder = (url: string): boolean => { const under = packTileUnder(url); return under !== undefined && assets.has(under); };
  const activeBuild = (item: Pick<PackBuild, 'model' | 'buildId'>, at = now()): PackBuild | undefined => {
    const build = current(at).builds.get(item.buildId);
    return build?.model === item.model && expiryOf(build) > at ? build : undefined;
  };

  /** Apply a rollback only to the model that owns the displaced runs. */
  async function discover(body: object, model?: string) {
    const { models } = body as { models?: (Rollback & { available: boolean })[] };
    const rows = model ? [latestPointer(body, model)] : Array.isArray(models) ? models.filter(r => r?.available === true) : [];
    const at = now();
    let changed = false;
    if (model) {
      const served = held.latest.get(model);
      if (served && deviceRuns.delete(served.buildId)) changed = true;
    }
    for (const row of rows) {
      if (row?.latestBuildId && deviceRuns.delete(row.latestBuildId)) changed = true;
      const served = row?.model ? held.latest.get(row.model) : undefined;
      if (served && deviceRuns.delete(served.buildId)) changed = true;
      for (const d of boundDecisions(held.packs, rollbackDecisions(row, at))) {
        if (mergeDecision(pending, d) && d[0] !== d[4]) mergeDecision(decisions, d);
      }
    }
    if (changed) await saveDeviceRuns();
    if (pending.size) {
      track(held.packs);
      await reload().catch(() => {});
    }
    const id = model && rows[0]?.latestBuildId, decision = id && pending.get(id);
    return decision && decision[4] !== id;
  }

  /**
   * Fall back to the stored copy on failure, timeout, 429 or 5xx. Legacy route packs also cover other non-2xx
   * responses. Discovery waits through JSON validation, with more time for a run still downloading.
   * Network errors, 429s and long, terrain, or unheld-data timeouts put the host on cooldown.
   */
  async function network(
    request: Request,
    stored: (() => Promise<Response>) | undefined,
    policy?: 'terrain' | 'legacy' | 'unheld' | Discovery,
    begun?: boolean
  ): Promise<Response> {
    request.signal.throwIfAborted();
    const host = new URL(request.url).origin;
    const fallback = async () => {
      const reply = await stored!();
      request.signal.throwIfAborted();
      return reply;
    };
    if (stored && now() < (down.get(host) ?? 0)) return fallback();
    const wait = policy === 'unheld' ? PATIENCE_MS : begun ? BEGUN_WAIT_MS : DISCOVERY_WAIT_MS;
    const deadline = new AbortController(), timer = stored && setTimeout(() => deadline.abort(), wait);
    const signal = AbortSignal.any([request.signal, deadline.signal]);
    try {
      const response = await fetch(request, { signal });
      if (!stored && !response.ok) return response;
      if (response.status === 429 || (policy === 'legacy' ? !response.ok : response.status >= 500)) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 429) {
          const at = now(), retry = retryDelayMs(response.headers.get('retry-after'), 0, at);
          backoff(host, at + (retry || NETWORK_DOWN_MS));
        }
      } else {
        down.delete(host);
        if (typeof policy === 'object' && response.ok) {
          const text = await readText(response, signal);
          const parsed: unknown = JSON.parse(text);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError();
          if (!response.headers.has(DEVICE_HEADER) && await discover(parsed, policy.model)) return stored ? fallback() : deviceMiss();
          request.signal.throwIfAborted();
          return decodedResponse(text, response);
        }
        return response;
      }
    } catch (error) {
      if (!stored) throw error;
      request.signal.throwIfAborted();
      // A long wait, or a terrain or unheld-data stall, is paid once: after it the stored copies answer first for a while, as after a failure.
      if (!deadline.signal.aborted || begun || policy === 'terrain' || policy === 'unheld') backoff(host, now() + NETWORK_DOWN_MS);
    } finally { clearTimeout(timer); }
    return fallback();
  }

  const openBuild = (build: PackBuild) => caches.open(buildCache(build.buildId));

  /** A pin can use any active run. Discovery follows a replacement once if it changed during the read. */
  async function heldLatest(build: PackBuild, url: string, pinned?: Cache, retry = true): Promise<Response | undefined> {
    const response = await matchPack(pinned ?? await openBuild(build), url);
    const body = response?.ok && await response.json() as { pointer: { latestBuildId: string; retained: Array<{ buildId: string; expiresAt: string }>; rolledBackFrom?: unknown; activation?: unknown }; manifest: { buildId: string; expiresAt: string } };
    if (pinned && !body) return;
    while (registry) await registry;
    const live = pinned ? activeBuild(build) : current().latest.get(build.model);
    if (!live) return;
    if (live.buildId !== build.buildId) return retry ? heldLatest(live, url, undefined, false) : undefined;
    if (!body || body.manifest?.buildId !== build.buildId || body.pointer?.latestBuildId !== build.buildId) return;
    const expiresAt = body.manifest.expiresAt = heldExpiry(live);
    if (pinned) return fromDevice(body.manifest);
    deviceRuns.add(live.buildId);
    await saveDeviceRuns();
    delete body.pointer.rolledBackFrom;
    delete body.pointer.activation;
    for (const entry of body.pointer.retained) if (entry.buildId === build.buildId) entry.expiresAt = expiresAt;
    return fromDevice(body);
  }

  async function catalog(): Promise<Response> {
    const text = await (await store()).get('meta', 'catalog');
    if (text) {
      while (registry) await registry;
      try {
        const state = current(), body = JSON.parse(text) as { models?: Array<{ model: string }> } | null;
        if (Array.isArray(body?.models)) {
          // Only models with a held run, each naming that run: it is available here whatever the API said of the model when the catalog was stored.
          const models = body.models.flatMap(entry => {
            const build = state.latest.get(entry.model);
            // The stored entry's freshness, error and rollback provenance describe the run the API had, which may be another.
            return build ? [{ ...entry, freshness: undefined, error: undefined, rolledBackFrom: undefined, activation: undefined, available: true, latestBuildId: build.buildId, cycle: build.cycle, expiresAt: heldExpiry(build) }] : [];
          });
          for (const entry of models) deviceRuns.add(entry.latestBuildId);
          await saveDeviceRuns();
          return fromDevice({ ...body, models });
        }
      } catch { /* corrupt catalog */ }
    }
    return deviceMiss();
  }

  // After the last run is masked, a delayed download still needs the next rollback order.
  function observing(state: Held, model?: string) {
    if (pending.size || (model ? state.latest.has(model) : state.latest.size)) return true;
    if (state.packs.length) for (const [, until, owner, order] of decisions.values()) {
      if (order && (!model || owner === model) && until > now()) return true;
    }
    return false;
  }

  return {
    handles(url) {
      const at = now(), state = current(at), item = target(url);
      if (registry || !item) return !!item;
      if ('buildId' in item) return activeBuild(item, at) !== undefined;
      return observing(state, item.model);
    },
    async respond(request, url) {
      while (registry) await registry;
      request.signal.throwIfAborted();
      const item = target(url), at = now(), state = current(at);
      if (!item) return fetch(request);
      if (!('buildId' in item)) {
        if (!observing(state, item.model)) return fetch(request);
        if (item.type === 'catalog') {
          return network(request, state.latest.size ? catalog : undefined, item, [...state.latest.values()].some(build => !build.held));
        }
        const build = state.latest.get(item.model);
        return network(request, build && (async () => {
          const live = current().latest.get(item.model);
          return live && await heldLatest(live, url.href) || deviceMiss();
        }), item, build && !build.held);
      }
      const build = activeBuild(item, at);
      if (!build) return fetch(request);
      // A stored copy that cannot be read is a miss: the network answers.
      try {
        let hit: Uint8Array | string | Response | null | undefined;
        if (item.type === 'tiles') {
          hit = await readTiles(await store(), item.buildId, item.frame, item.kind, item.first, item.last);
        } else if (item.type === 'point') {
          hit = await readPoint(await store(), item.buildId, item.route, item, item.frames, item.layers);
        } else {
          const cache = await openBuild(build);
          hit = await matchPack(cache, url.href);
          if (!hit && item.type === 'run') hit = await heldLatest(build, `${url.origin}${latestManifestPath(build.model)}`, cache);
          if (!hit) for (const legacy of legacyRoutePackUrls(url)) {
            const stored = await matchPack(cache, legacy);
            if (stored) return network(request, async () => {
              while (registry) await registry;
              return activeBuild(build) ? markDevice(stored) : deviceMiss();
            }, 'legacy');
          }
        }
        // The run can expire or be withdrawn while storage reads are in flight.
        if (hit) {
          while (registry) await registry;
          if (!request.signal.aborted && activeBuild(build)) return hit instanceof Response ? markDevice(hit) : deviceReply(hit);
        }
      } catch { /* fall through */ }
      request.signal.throwIfAborted();
      // What the device lacks goes to the network; when discovery came from the device or the host is on cooldown, a stall answers as missing once per host.
      if (deviceRuns.has(item.buildId) || now() < (down.get(url.origin) ?? 0)) {
        return network(request, async () => deviceMiss(), 'unheld');
      }
      try { return await fetch(request); }
      catch (error) { if (request.signal.aborted) throw error; return deviceMiss(); }
    },
    holdsAsset: url => !!indexing || assets.has(assetKey(url)) || fallbackFor(url) !== undefined || heldUnder(url),
    async asset(request) {
      while (indexing) await indexing;
      const exact = assets.get(assetKey(request.url));
      if (exact) {
        const hit = await matchPack(await openAssets(), exact).catch(() => undefined);
        if (hit) return hit.headers.has(REVALIDATE_HEADER) ? network(request, async () => hit) : hit;
      }
      const fallback = fallbackFor(request.url);
      if (fallback) {
        return network(request, async () => {
          const hit = await matchPack(await openAssets(), fallback).catch(() => undefined);
          return hit ? markDevice(hit) : deviceMiss();
        });
      }
      // Terrain over a held tile reads as missing when the network fails or stalls, so the map climbs to the held one;
      // a stall marks the host down, or each finer zoom pays the wait in turn.
      return heldUnder(request.url) ? network(request, async () => new Response(null, { status: 404 }), 'terrain') : fetch(request);
    },
    refresh
  };
}
