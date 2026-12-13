import { packTileUnder } from '../features/map/dem';
import { DEVICE_HEADER, MISS_HEADER } from '../platform/discovery';
import { ASSET_CACHE, assetKey, buildCache, heldBuilds, keptUntil, readPoint, readTiles, REVALIDATE_HEADER, type PackBuild, type PackStore, type PointRoute } from '../features/packs/pack-store';

/** What an API URL asks for, as far as held builds are concerned. */
type Target =
  | { readonly type: 'tiles'; readonly model: string; readonly buildId: string; readonly frame: string; readonly kind: string; readonly first: number; readonly last: number }
  | { readonly type: 'point'; readonly model: string; readonly buildId: string; readonly route: PointRoute; readonly lat: number; readonly lon: number; readonly frames: readonly string[]; readonly layers: readonly string[] }
  | { readonly type: 'build'; readonly model: string; readonly buildId: string }
  | { readonly type: 'latest'; readonly model: string }
  | { readonly type: 'catalog' };

const RUN = /^\/v1\/models\/([^/]+)\/runs\/([^/]+)(?:\/(.+))?$/, TILES = /^data\/([^/]+)\/([a-z0-9-]+)\/(\d+)(?:-(\d+))?$/, LATEST = /^\/v1\/models\/([^/]+)\/latest$/;

function target(url: URL): Target | null {
  if (url.pathname === '/v1/catalog') return { type: 'catalog' };
  const latest = LATEST.exec(url.pathname);
  if (latest) return { type: 'latest', model: decodeURIComponent(latest[1]!) };
  const run = RUN.exec(url.pathname);
  if (!run) return null;
  const model = decodeURIComponent(run[1]!), buildId = decodeURIComponent(run[2]!), rest = run[3];
  if (rest === 'sample' || rest === 'profile') {
    const lat = Number(url.searchParams.get('lat')), lon = Number(url.searchParams.get('lon')), frames = url.searchParams.get('frame'), layers = url.searchParams.get('layers');
    // `frame=all` and a request without its point are not stored that way: the cache or the network answers.
    if (frames && frames !== 'all' && layers && Number.isFinite(lat) && Number.isFinite(lon)) return { type: 'point', model, buildId, route: rest, lat, lon, frames: frames.split(','), layers: layers.split(',') };
  }
  const tiles = rest ? TILES.exec(rest) : null;
  if (!tiles) return { type: 'build', model, buildId };
  const first = Number(tiles[3]), last = tiles[4] === undefined ? first : Number(tiles[4]);
  return last < first ? null : { type: 'tiles', model, buildId, frame: decodeURIComponent(tiles[1]!), kind: tiles[2]!, first, last };
}

/** The API's answer for a resource it does not have; the app's loaders already handle it. */
const notFound = (): Response => new Response(JSON.stringify({ type: 'urn:windy-av:unknown-resource', title: 'unknown-resource', status: 404, detail: 'Not held on this device' }),
  { status: 404, headers: { 'content-type': 'application/problem+json', 'cache-control': 'no-store', [MISS_HEADER]: '1', 'access-control-expose-headers': MISS_HEADER } });
/** The device's stored copy of a discovery response, marked so the page knows the API did not answer. */
const fromDevice = (body: unknown): Response => Response.json(body, { headers: { [DEVICE_HEADER]: '1', 'access-control-expose-headers': DEVICE_HEADER } });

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
export function createHeldResponder(deps: { store: () => Promise<PackStore>; caches: Pick<CacheStorage, 'open'>; fetch: typeof fetch; now?: () => number }): HeldResponder {
  const now = deps.now ?? Date.now;
  let held: Awaited<ReturnType<typeof heldBuilds>> | null = null;
  /** Hosts that failed lately, and until when their stored copies answer first. */
  const down = new Map<string, number>();
  /** Stored map files by `assetKey`, each with the address it is stored under: a build before keys stored tiles under their dated one. */
  let loads = 0, assets: Map<string, string> | null = null;
  // The latest call wins, whichever read finishes first.
  const load = async () => {
    const turn = ++loads, db = await deps.store(), [next, packs, keys] = await Promise.all([heldBuilds(db, now()), db.count('packs'), deps.caches.open(ASSET_CACHE).then(cache => cache.keys())]);
    // The map is held apart from the forecasts: an area whose runs have all expired still draws what it stored of its map.
    if (turn === loads) { held = next; assets = new Map(packs ? keys.map(key => [assetKey(key.url), key.url]) : []); }
  };
  let loading: Promise<unknown> = load().catch(() => { held = { builds: new Map(), latest: new Map() }; assets = new Map(); });

  const heldUnder = (url: string): boolean => { const under = packTileUnder(url); return under !== undefined && assets!.has(under); };
  const isLive = (build: PackBuild | undefined, at = now()): build is PackBuild => Boolean(build && (build.held ? keptUntil(build) : build.throughMs) > at);
  const activeBuild = (state: Awaited<ReturnType<typeof heldBuilds>>, item: Extract<Target, { buildId: string }>, at = now()): PackBuild | undefined => {
    const build = state.builds.get(item.buildId);
    return build?.model === item.model && isLive(build, at) ? build : undefined;
  };

  /**
   * `request` from the network within `wait`; `stored` when it fails, takes longer, answers 5xx
   * (or any non-2xx when `okOnly`), or its host failed within the last `NETWORK_DOWN_MS`. A timeout marks the host
   * down when `downOnTimeout`.
   */
  async function network(request: Request, stored: () => Promise<Response>, wait = DISCOVERY_WAIT_MS, okOnly = false, downOnTimeout = wait > DISCOVERY_WAIT_MS): Promise<Response> {
    const host = new URL(request.url).origin;
    if (now() < (down.get(host) ?? 0)) return stored();
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, wait), abort = () => controller.abort();
    request.signal.addEventListener('abort', abort, { once: true });
    try {
      const response = await deps.fetch(request, { signal: controller.signal });
      down.delete(host);
      if (okOnly ? response.ok : response.status < 500) return response;
    } catch (error) {
      if (request.signal.aborted) throw error;
      // A long wait, or a terrain stall, is paid once: after it the stored copies answer first for a while, as after a failure.
      if (!timedOut || downOnTimeout) down.set(host, now() + NETWORK_DOWN_MS);
    } finally { clearTimeout(timer); request.signal.removeEventListener('abort', abort); }
    return stored();
  }

  const cached = async (build: PackBuild, url: URL): Promise<Response | undefined> => {
    const cache = await deps.caches.open(buildCache(build.buildId)), hit = await cache.match(url.href, { ignoreVary: true });
    if (hit) return hit;
    const run = RUN.exec(url.pathname);
    if (run && !run[3] && decodeURIComponent(run[1]!) === build.model && keptUntil(build) > now()) {
      const latest = new URL(url); latest.pathname = `/v1/models/${encodeURIComponent(build.model)}/latest`; latest.search = '?expand=manifest';
      const stored = await cache.match(latest.href, { ignoreVary: true });
      if (stored?.ok) {
        const body = await (await heldLatest(stored, build)).json() as { manifest: { buildId: string } };
        if (body.manifest.buildId === build.buildId) return Response.json(body.manifest);
      }
    }
    return undefined;
  };

  const legacyRoutePack = async (build: PackBuild, url: URL): Promise<Response | undefined> => {
    if (!url.pathname.endsWith('/route-pack') || url.searchParams.get('version') !== '2') return undefined;
    const legacy = new URL(url); legacy.searchParams.delete('version');
    return (await deps.caches.open(buildCache(build.buildId))).match(legacy.href, { ignoreVary: true });
  };

  /** The stored `latest` with the run's expiry moved to its last stored hour, which the app checks before drawing. */
  async function heldLatest(response: Response | undefined, build: PackBuild): Promise<Response> {
    if (!response?.ok) return response ?? notFound();
    const body = await response.json() as { pointer: { retained: Array<{ buildId: string; expiresAt: string }> }; manifest: { expiresAt: string } };
    const expiresAt = body.manifest.expiresAt = new Date(keptUntil(build)).toISOString();
    for (const entry of body.pointer.retained) if (entry.buildId === build.buildId) entry.expiresAt = expiresAt;
    return fromDevice(body);
  }

  async function catalog(): Promise<Response> {
    const text = await (await deps.store()).get('meta', 'catalog');
    if (text === undefined) return notFound();
    const body = JSON.parse(text) as { models: Array<{ model: string }> };
    // Only models with a held run, each naming that run: it is available here whatever the API said of the model when the catalog was stored.
    const models = body.models.flatMap(entry => {
      const build = held!.latest.get(entry.model);
      // The stored entry's freshness and error describe the run the API had, which may be another.
      return build && keptUntil(build) > now() ? [{ ...entry, freshness: undefined, error: undefined, available: true, latestBuildId: build.buildId, cycle: build.cycle, expiresAt: new Date(keptUntil(build)).toISOString() }] : [];
    });
    return fromDevice({ ...body, models });
  }

  return {
    handles(url) {
      if (!held) return target(url) !== null;
      const item = target(url), at = now();
      if (!item) return false;
      if (item.type === 'catalog') return [...held.latest.values()].some(build => isLive(build, at));
      if (item.type === 'latest') return isLive(held.latest.get(item.model), at);
      return activeBuild(held, item, at) !== undefined;
    },
    async respond(request, url) {
      await loading;
      const item = target(url), state = held!, at = now();
      if (item?.type === 'catalog' && [...state.latest.values()].some(build => isLive(build, at))) {
        return network(request, catalog, [...state.latest.values()].every(build => build.held) ? undefined : BEGUN_WAIT_MS);
      }
      if (item?.type === 'latest') {
        const build = state.latest.get(item.model);
        if (isLive(build, at)) return network(request, async () => heldLatest(await cached(build, url), build), build.held ? undefined : BEGUN_WAIT_MS);
      }
      const build = item && 'buildId' in item ? activeBuild(state, item, at) : undefined;
      if (!build || !item) return deps.fetch(request);
      // A stored copy that cannot be read is a miss: the network answers.
      try {
        if (item.type === 'tiles') {
          const bytes = await readTiles(await deps.store(), item.buildId, item.frame, item.kind, item.first, item.last);
          if (bytes) return new Response(bytes as BodyInit, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length) } });
        } else if (item.type === 'point') {
          const body = await readPoint(await deps.store(), item.buildId, item.route, item, item.frames, item.layers);
          if (body) return new Response(body, { headers: { 'content-type': 'application/json' } });
        } else {
          const hit = await cached(build, url);
          if (hit) return hit;
          const legacy = await legacyRoutePack(build, url);
          if (legacy) return network(request, async () => legacy, DISCOVERY_WAIT_MS, true);
        }
      } catch { /* fall through */ }
      // What the device lacks is the network's to answer, however slowly; its failure reads as the API's 404, which the loaders draw as no data.
      try { return await deps.fetch(request); }
      catch (error) { if (request.signal.aborted) throw error; return notFound(); }
    },
    holdsAsset: url => !assets || assets.has(assetKey(url)) || heldUnder(url),
    async asset(request) {
      await loading;
      const stored = assets!.get(assetKey(request.url)), hit = stored ? await (await deps.caches.open(ASSET_CACHE)).match(stored, { ignoreVary: true }).catch(() => undefined) : undefined;
      // Terrain over a held tile reads as missing when the network fails or stalls, so the map climbs to the held one;
      // a stall marks the host down, or each finer zoom pays the wait in turn.
      if (!hit) return heldUnder(request.url) ? network(request, async () => new Response(null, { status: 404 }), DISCOVERY_WAIT_MS, false, true) : deps.fetch(request);
      return hit.headers.has(REVALIDATE_HEADER) ? network(request, async () => hit) : hit;
    },
    refresh: () => loading = load().catch(() => {})
  };
}
