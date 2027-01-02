import { DAY_MS } from '@av/contracts/time';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { routePath } from 'hono/route';
import { latestPath } from '@av/contracts/paths';
import { nominalGridSpacingMeters, PRODUCTS } from '@av/contracts/models';
import {
  type ProductDefinition,
  CATALOG_MODEL_ERRORS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  LAYER_IDS,
  MAX_RETAINED_BUILDS,
  PALETTES,
  PROBE_PREFIX,
  computeFreshness,
  isPaletteId,
  modelPointerSchema,
  ARTIFACT_MAX_ZOOM_CAPABILITY, MANIFEST_FORMAT_CAPABILITIES, readerDigest, sha256Hex,
  type CatalogModelEntry,
  type CatalogModelError,
  type ModelId,
  type ModelPointer,
  type StoredModelPointer } from '@av/contracts';
import { serveSample, serveSamples } from './sample';
import { serveRoutePack, serveRoutePacks } from './route-pack';
import { serveRouteEstimate } from './xc-estimate';
import { xcTile } from './xc';
import { PROFILE_DIAGNOSTIC_VERSION, serveProfile } from './profile';
import { serveTransect } from './transect';
import { paletteSvg } from './palette-svg';
import { serveRidge } from './ridge';
import { type RequestMetrics, boundResponse, mapBounded, r2WaitDuration, ResourceLimitError, StorageUnavailableError, waitFor, type WaitContext } from './resources';
import { FINE_TOP, WIND_INDEX_ENTRIES, WIND_PACK_MAX_BYTES, WIND_PACK_MAX_QUERY_CHARS, WIND_PACK_MAX_SPANS, validFrameSpan } from '@av/contracts/wind-data';
import { projectTops, frameLayout, windChunk, windFrame, windSpanBytes, windSpanRanges, windSpans } from './wind-data';
import { historyTile, launchHours, launchTile } from './launches';
import { historyUntil, keptManifest, keptRuns } from './history';
import { seriesChunks, seriesIndex } from './wind-series';
import { pointer, pointerCacheState, admit, manifest, provenanceReference, publicManifest, readProvenance, readProvenanceFrame, requireMapData } from './publication';
import { asProblem, ensureLive, query, unknownQuery, response, json, taggedJson, finish, cached, canonicalRequest, edgeRevalidate, gzipOnSend, mapCacheRepresentation, problemResponse, validIp, validateId, canceledRequest, handleError } from './http';
import { admitProbe } from './probe';
import { Problem, fail } from './problem';
import { apiDocs } from './api-docs';
import { handleClientError } from './client-error';
import { ROUTES, type Route } from './routes';
import openApiDocument from './openapi-document.json';

type Env = {
  Bindings: {
    BUCKET: R2Bucket;
    SAMPLE_RATE_LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> };
    NUMERIC_RATE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
    ESTIMATE_RATE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
    CLIENT_ERROR_RATE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
    CLIENT_ERRORS?: AnalyticsEngineDataset;
    AV_LOCAL_DEVELOPMENT?: string;
    AV_DEPLOYMENT_ID?: string;
    AV_REQUEST_METRICS?: string;
    AV_RESPONSE_CACHE?: string;
    AV_PROBE_ENV?: string;
    AV_AIRSPACE_URL?: string;
    AV_ROUTE_SERIES?: string;
    AV_ROUTE_WEATHER?: string;
  };
};

export function createApp({ products = Object.fromEntries(PRODUCTS.map(product => [product.modelId, product])) }: { products?: Record<string, ProductDefinition> } = {}) {
let discoveryConfig: Promise<string> | undefined;
async function discovery(c: Context<Env>, build: () => unknown, observed: readonly (ModelPointer | Problem)[], expiries: readonly string[] = [], expiresAt?: string): Promise<Response> {
  const states = observed.map(pointerCacheState), now = Date.now();
  if (states.some(state => !state)) {
    if (expiresAt) ensureLive(expiresAt);
    c.req.raw.signal.throwIfAborted();
    const metrics = (c.executionCtx as WaitContext).metrics;
    if (metrics) metrics.responseCache = 'bypass';
    return finish(c.req.raw, await taggedJson(build()));
  }
  const deadlines = states.map(state => state!.until);
  for (const expiry of expiries) {
    const deadline = Date.parse(expiry);
    if (deadline > now) deadlines.push(deadline);
  }
  const until = deadlines.length ? Math.min(...deadlines) : now;
  const config = await (discoveryConfig ??= sha256Hex(new TextEncoder().encode(JSON.stringify(products))));
  const representation = `discovery-v2:${config}:${c.env.AV_DEPLOYMENT_ID ?? 'local'}:${states.map(state => state!.identity).join(':')}`;
  return cached(c.req.raw, expiresAt, c.executionCtx, () => taggedJson(build()), representation, until);
}
const modelId = (c: Context<Env>): ModelId => {
  const value = requiredParam(c, 'model');
  if (!Object.hasOwn(products, value)) fail(404, 'unknown-model', 'Unknown model');
  const metrics = (c.executionCtx as WaitContext).metrics;
  if (metrics) metrics.model = value;
  return value;
};
const app = new Hono<Env>();

app.use('*', (c, next) => {
  const metrics = (c.executionCtx as WaitContext).metrics;
  const route = routePath(c, -1);
  if (metrics && route && route !== '*') metrics.route = route;
  return next();
});

const rateLimit = (kind: NonNullable<Route['limiter']>): MiddlewareHandler<Env> => async (c, next) => {
  const { signal } = c.req.raw;
  signal.throwIfAborted();
  const ip = c.req.header('CF-Connecting-IP');
  const key = ip === undefined && c.env.AV_LOCAL_DEVELOPMENT === 'true' ? 'localhost' : ip;
  const limiter = kind === 'Sample'
    ? c.env.SAMPLE_RATE_LIMITER
    : kind === 'ClientError'
      ? c.env.CLIENT_ERROR_RATE_LIMITER
      : c.env.NUMERIC_RATE_LIMITER;
  if (!key || (ip !== undefined && !validIp(ip)) || !limiter) {
    fail(503, 'rate-limit-unavailable', `${kind} rate limit unavailable`);
  }
  let allowed: { success: boolean };
  try {
    allowed = await waitFor(limiter.limit({ key }), signal);
  } catch {
    signal.throwIfAborted();
    return fail(503, 'rate-limit-unavailable', `${kind} rate limit unavailable`);
  }
  if (typeof allowed?.success !== 'boolean') fail(503, 'rate-limit-unavailable', `${kind} rate limit unavailable`);
  if (!allowed.success) fail(429, 'rate-limit-exceeded', `${kind} request rate exceeded`);
  await next();
};
for (const { path, limiter } of Object.values(ROUTES)) {
  if (limiter) app.use(path, rateLimit(limiter));
}

function requiredParam(c: Context<Env>, name: string): string {
  const value = c.req.param(name);
  if (value === undefined) fail(400, 'invalid-parameter', 'Invalid request parameters');
  return value;
}

/** Registers `route`'s handler after its query, then its path parameters, pass their schemas and no other query key is present. */
function get(route: Route, handler: (c: Context<Env>, url: URL) => Promise<Response> | Response): void {
  app.get(route.path, c => {
    const url = new URL(c.req.url);
    const values = Object.fromEntries(Object.entries(c.req.queries()).map(([key, list]) => [key, list.length === 1 ? list[0] : list]));
    const issues = [route.query.safeParse(values), route.params.safeParse(c.req.param())].flatMap(result => result.error?.issues ?? []);
    if (issues.length) fail(400, 'invalid-parameter', `Invalid parameter: ${[...new Set(issues.map(issue => issue.path.join('.')))].join(', ')}`);
    query(url, Object.keys(route.query.shape));
    return handler(c, url);
  });
}

let readers: Promise<Record<string, string>> | undefined;
get(ROUTES.health, async c =>
  json({ ok: true, deploymentId: c.env.AV_DEPLOYMENT_ID, capabilities: [ARTIFACT_MAX_ZOOM_CAPABILITY, ...MANIFEST_FORMAT_CAPABILITIES],
    readers: await (readers ??= Promise.all(Object.entries(products).map(async ([model, product]) => [model, await readerDigest(product)] as const)).then(Object.fromEntries)) }));

// Log each lift fallback report, including CPU drawing on devices without shader support.
app.get(ROUTES.liftFallback.path, c => {
  const url = new URL(c.req.url);
  query(url, ['model', 'layer', 'scope', 'raster']);
  const { model, layer, scope, raster } = Object.fromEntries(url.searchParams);
  if (!model || !Object.hasOwn(products, model) || !layer || !(LAYER_IDS as readonly string[]).includes(layer)
    || !['frame', 'build', 'device', 'cpu'].includes(scope ?? '') || (raster !== 'coarse' && raster !== 'full')) fail(400, 'invalid-query', 'Invalid fallback report');
  console.log(JSON.stringify({ event: 'lift-raster-fallback', deploymentId: c.env.AV_DEPLOYMENT_ID, model, layer, scope, raster }));
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
});

app.post(ROUTES.clientError.path, c => handleClientError(c.req.raw, c.env.CLIENT_ERRORS));

const catalogMetadata = new Map(Object.entries(products).map(([model, product]) => [model, {
  model, label: product.label,
  nominalDxMeters: nominalGridSpacingMeters(product.grid, product.bounds),
  bounds: [...product.bounds] as [number, number, number, number]
}]));

function unavailableCatalogModel(model: string, error: CatalogModelError): CatalogModelEntry {
  return { ...catalogMetadata.get(model)!, available: false, error };
}

function rollbackFields(ptr: StoredModelPointer): Pick<ModelPointer, 'rolledBackFrom' | 'activation'> {
  const activations = ptr.activations;
  if (!activations?.length || activations[0]!.buildId !== ptr.latestBuildId || activations[0]!.kind !== 'rollback') return {};
  const displaced: string[] = [];
  const seen = new Set<string>([ptr.latestBuildId]);
  const push = (id: string | undefined) => {
    if (id && !seen.has(id) && displaced.length < MAX_RETAINED_BUILDS) {
      seen.add(id);
      displaced.push(id);
    }
  };
  for (const entry of activations) {
    if (entry.kind !== 'rollback') break;
    push(entry.previousBuildId);
    if (displaced.length >= MAX_RETAINED_BUILDS) break;
  }
  const priorPublishIdx = activations.findIndex((entry, idx) => idx > 0 && entry.kind === 'publish' && entry.buildId === ptr.latestBuildId);
  for (let i = 1; i < priorPublishIdx && displaced.length < MAX_RETAINED_BUILDS; i++) {
    push(activations[i]!.buildId);
  }
  if (!displaced.length) return {};
  return { rolledBackFrom: displaced, ...(ptr.epoch ? { activation: [ptr.epoch, activations[0]!.seq] } : {}) };
}

get(
  ROUTES.catalog,
  async c => {
    const reqScope = new AbortController(), deadlineAt = Date.now() + DEFAULT_REQUEST_TIMEOUT_MS;
    const deadlineTimer = setTimeout(() => reqScope.abort(new ResourceLimitError('Catalog read deadline exceeded')), DEFAULT_REQUEST_TIMEOUT_MS);
    const signal = AbortSignal.any([c.req.raw.signal, reqScope.signal]);
    try {
      const results = await Promise.all(
        Object.entries(products).map(async ([model, product]): Promise<{ row: CatalogModelEntry; observed: ModelPointer | Problem }> => {
          let ptr: StoredModelPointer | undefined, retried = false;
          for (;;) {
            try {
              ptr ??= await pointer(c.env.BUCKET, model, false, c.executionCtx, signal);
              const entry = await admit(c.env.BUCKET, model, ptr.latestBuildId, c.executionCtx, ptr, signal);
              const m = await manifest(c.env.BUCKET, model, ptr.latestBuildId, entry, c.executionCtx, product, signal);
              const outlookFrames = m.frames.length - (m.mapFrameCount ?? m.frames.length);
              return { observed: ptr, row: {
                ...catalogMetadata.get(model)!,
                available: true,
                latest: latestPath(model),
                latestBuildId: m.buildId,
                ...rollbackFields(ptr),
                cycle: m.cycle,
                expiresAt: m.expiresAt,
                surfaces: m.surfaces.map(({ id, kind, layers, coverage }) => ({ id, kind, layers, coverage })),
                freshness: computeFreshness(m),
                ...(outlookFrames > 0 ? { outlookFrames } : {})
              } };
            } catch (caught) {
              // Retry a transient storage read at most once per model and request; an unavailable model leaves the others listed uncached.
              c.req.raw.signal.throwIfAborted();
              const storage = caught instanceof StorageUnavailableError;
              if (storage && !retried && !reqScope.signal.aborted && Date.now() < deadlineAt) { retried = true; continue; }
              if (storage || (reqScope.signal.aborted && caught === reqScope.signal.reason)) {
                console.error('Storage read failed', storage ? (caught.cause ?? caught.message) : caught);
                return { observed: new Problem(503, 'storage-unavailable', 'Publication or archive unavailable'), row: unavailableCatalogModel(model, 'storage-unavailable') };
              }
              if (caught instanceof Problem && (CATALOG_MODEL_ERRORS as readonly string[]).includes(caught.code)) {
                const code = caught.code as CatalogModelError;
                if (code === 'publication-invalid' || code === 'publication-incomplete') console.warn('Catalog publication unavailable', { model, code });
                return { observed: caught, row: unavailableCatalogModel(model, code) };
              }
              throw caught;
            }
          }
        })
      );
      // The Worker version that built this representation, so a deployment check can tell an old isolate's catalog apart.
      const deployment = c.env.AV_DEPLOYMENT_ID ? { deploymentId: c.env.AV_DEPLOYMENT_ID } : {};
      const expiries = results.flatMap(({ row }) => row.expiresAt === undefined ? [] : [row.expiresAt]);
      const expiresAt = expiries.length ? new Date(Math.min(...expiries.map(Date.parse))).toISOString() : undefined;
      try {
        return await discovery(c, () => ({ models: results.map(({ row }) => row), ...deployment }), results.map(({ observed }) => observed), expiries, expiresAt);
      } catch (error) {
        if (!(error instanceof Problem) || error.code !== 'not-retained') throw error;
        const now = Date.now();
        const models = results.map(({ row }) => row.expiresAt !== undefined && Date.parse(row.expiresAt) <= now
          ? unavailableCatalogModel(row.model, 'not-retained') : row);
        return finish(c.req.raw, json({ models, ...deployment }));
      }
    } finally {
      clearTimeout(deadlineTimer);
      reqScope.abort();
    }
  }
);

get(
  ROUTES.latest,
  async (c, url) => {
    const model = modelId(c);
    const signal = c.req.raw.signal;
    const ptr = await pointer(c.env.BUCKET, model, false, c.executionCtx, signal);
    const entry = await admit(c.env.BUCKET, model, ptr.latestBuildId, c.executionCtx, ptr, signal);
    const m = await manifest(c.env.BUCKET, model, ptr.latestBuildId, entry, c.executionCtx, products[model], signal);
    const metrics = (c.executionCtx as WaitContext).metrics;
    if (metrics) metrics.buildId = m.buildId;
    const servedManifest = publicManifest(m, url.origin);
    return discovery(c, () => ({
      pointer: modelPointerSchema.parse({ ...ptr, ...rollbackFields(ptr) }),
      ...(url.searchParams.has('expand') ? {
        manifest: servedManifest,
        templates: {}
      } : {}),
      freshness: computeFreshness(m)
    }), [ptr], ptr.retained.map(item => item.expiresAt), m.expiresAt);
  }
);

get(
  ROUTES.runs,
  async c => {
    const model = modelId(c);
    const ptr = await pointer(c.env.BUCKET, model, false, c.executionCtx, c.req.raw.signal);
    const retained = ptr.retained.filter(item => Date.parse(item.expiresAt) > Date.now());
    // Filtered again when built: the cache lookup can cross an expiry.
    return discovery(c, () => ({ model, retained: modelPointerSchema.parse(ptr).retained.filter(item => Date.parse(item.expiresAt) > Date.now()) }), [ptr], retained.map(item => item.expiresAt));
  }
);

get(
  ROUTES.build,
  async (c, url) => {
    const { manifest: m } = await pinnedBuild(c);
    const served = publicManifest(m, url.origin);
    return cached(c.req.raw, m.expiresAt, c.executionCtx, async () => json(served, m.expiresAt, `manifest-${m.buildId}-v2`), 'source-v2');
  }
);

get(
  ROUTES.provenance,
  async (c, url) => {
    const m = await pinnedManifest(c);
    const reference = provenanceReference(m);
    return cached(c.req.raw, m.expiresAt, c.executionCtx, async () => {
      const frame = url.searchParams.get('frame');
      if (frame) {
        const value = await readProvenanceFrame(c.env.BUCKET, m, frame, c.executionCtx, c.req.raw.signal);
        return response(value.bytes as Uint8Array<ArrayBuffer>, 'application/json; charset=utf-8', m.expiresAt, value.sha256);
      }
      const bytes = await readProvenance(c.env.BUCKET, m, reference, c.executionCtx, c.req.raw.signal);
      return response(bytes as Uint8Array<ArrayBuffer>, 'application/json; charset=utf-8', m.expiresAt, reference.sha256);
    });
  }
);

async function pinnedBuild(c: Context<Env>) {
  const model = modelId(c), buildId = requiredParam(c, 'buildId'), signal = c.req.raw.signal;
  const metrics = (c.executionCtx as WaitContext).metrics, started = performance.now();
  const beforeReads = metrics?.r2Reads ?? 0, beforeBytes = metrics?.r2Bytes ?? 0;
  try {
    const probe = c.req.header('authorization')?.startsWith('AV-Probe ')
      ? await admitProbe(c.env.BUCKET, c.req.raw, c.executionCtx, c.env.AV_PROBE_ENV, model, buildId) : undefined;
    const entry = probe?.entry ?? await admit(c.env.BUCKET, model, buildId, c.executionCtx, undefined, signal);
    if (metrics) metrics.buildId = buildId;
    return { entry, manifest: await manifest(c.env.BUCKET, model, buildId, entry, c.executionCtx, products[model], signal, probe?.digest) };
  } finally {
    if (metrics) {
      metrics.admitMs = performance.now() - started;
      metrics.admitR2Reads = metrics.r2Reads - beforeReads;
      metrics.admitR2Bytes = metrics.r2Bytes - beforeBytes;
    }
  }
}
const pinnedManifest = async (c: Context<Env>) => (await pinnedBuild(c)).manifest;

const noSeries = (): never => fail(404, 'unknown-resource', 'No series copy of this build');

app.get(ROUTES.dataLayout.path, async c => {
  query(new URL(c.req.url), []);
  const { entry, manifest: m } = await pinnedBuild(c);
  const mapData = requireMapData(m, entry);
  return edgeRevalidate(await cached(c.req.raw, m.expiresAt, c.executionCtx, async () => {
    const bytes = await frameLayout(c.env.BUCKET, m, entry, c.executionCtx, c.req.raw.signal);
    return response(bytes, 'application/json; charset=utf-8', m.expiresAt, await sha256Hex(bytes));
  }, mapCacheRepresentation(mapData)));
});
app.get(ROUTES.dataFrame.path, async c => {
  query(new URL(c.req.url), []);
  const frame = validateId(requiredParam(c, 'frame'));
  const { entry, manifest: m } = await pinnedBuild(c);
  const mapData = requireMapData(m, entry);
  return edgeRevalidate(await cached(c.req.raw, m.expiresAt, c.executionCtx, async () => {
    const loaded = await windFrame(c.env.BUCKET, m, entry, frame, c.executionCtx, c.req.raw.signal);
    return response(loaded.bytes as Uint8Array<ArrayBuffer>, 'application/json; charset=utf-8', m.expiresAt, loaded.sha256);
  }, mapCacheRepresentation(mapData)));
});

/** A chunk span as its URL names it (`kind`, then `tile` or `first-last`), or a 400. */
function chunkSpan(name: string, tile: string) {
  // A projection is charged and verified as the full source chunk.
  const top = name === FINE_TOP, kind = top ? 'fine' : name;
  const span = /^(0|[1-9][0-9]{0,9})(?:-(0|[1-9][0-9]{0,9}))?$/.exec(tile), start = span ? Number(span[1]) : -1, end = span ? Number(span[2] ?? span[1]) : -1;
  if ((kind !== 'wind' && kind !== 'fine' && !/^(?:(?:overview|lift)-[1-9][0-9]{0,4}|field-[a-z][a-z0-9-]{0,62}[a-z0-9])$/.test(kind)) || !validFrameSpan(start, end)) fail(400, 'invalid-parameter', 'Invalid wind chunk');
  return { kind, top, start, count: end - start + 1 };
}
/**
 * R2 reads one frame pack keeps in flight. A download settles at about six packs at once, measured, and a pack names about
 * ten groups: six reads each stay near the isolate's 32 at once. At the client's limit of twelve packs the rest wait in the
 * isolate's queue of 128.
 */
const PACK_READS = 6;
/** The longest range one pack read covers when it joins spans of one shard: what lies between them is read and dropped. */
const PACK_RANGE_BYTES = 256 * 1024;
/**
 * `GET …/data/{frame}/pack?spans=kind:first-last,…`: the named chunk spans of one frame, verified as single spans are and
 * joined in the order asked. A download reads a frame in one request, and the frame's descriptor and indexes once.
 * 404 when any chunk is absent: the caller reads that frame span by span.
 */
app.get(ROUTES.dataPack.path, async c => {
  const url = new URL(c.req.url);
  query(url, ['spans']);
  const frame = validateId(requiredParam(c, 'frame')), named = url.searchParams.get('spans') ?? '', list = named.split(',');
  if (named.length > WIND_PACK_MAX_QUERY_CHARS || list.length > WIND_PACK_MAX_SPANS) fail(400, 'invalid-parameter', 'Invalid wind pack');
  const spans = list.map(item => { const at = item.indexOf(':'); return chunkSpan(item.slice(0, Math.max(0, at)), item.slice(at + 1)); });
  const { entry, manifest: m } = await pinnedBuild(c);
  const mapData = requireMapData(m, entry);
  const variant = mapCacheRepresentation(mapData);
  return gzipOnSend(edgeRevalidate(await cached(canonicalRequest(c.req.raw, url, { spans: named }), m.expiresAt, c.executionCtx, async () => {
    // Sized from the descriptor before any chunk is read.
    const { bytes, chunkBytes } = await windSpanBytes(c.env.BUCKET, m, entry, frame, spans, c.executionCtx, c.req.raw.signal);
    if (bytes > WIND_PACK_MAX_BYTES) fail(400, 'invalid-parameter', 'Wind pack exceeds byte budget');
    // Neighbouring spans of one shard are one R2 read: a download names a shard's chunks in order. Each group's bytes
    // go to `at`, where the spans before it end.
    const groups = windSpanRanges(spans, chunkBytes, { maxRangeBytes: PACK_RANGE_BYTES });
    const body = new Uint8Array(bytes);
    await mapBounded(groups, PACK_READS, c.req.raw.signal, (group, reads) =>
      windSpans(c.env.BUCKET, m, entry, frame, group.kind, group.spans, c.executionCtx, reads, { body, at: group.at }));
    let from = 0, at = 0;
    for (const [i, span] of spans.entries()) {
      const size = chunkBytes[i]! * span.count;
      if (span.top) at = projectTops(body, from, at, span.count);
      else {
        if (at !== from) body.copyWithin(at, from, from + size);
        at += size;
      }
      from += size;
    }
    return response(body.subarray(0, at), 'application/octet-stream', m.expiresAt, `pack-${frame}-${await sha256Hex(new TextEncoder().encode(`${named}|${variant}`))}`);
  }, variant)));
});

app.get(ROUTES.dataChunk.path, async c => {
  query(new URL(c.req.url), []);
  const frame = validateId(requiredParam(c, 'frame')), { kind, top, start, count } = chunkSpan(requiredParam(c, 'kind'), requiredParam(c, 'tile'));
  const { entry, manifest: m } = await pinnedBuild(c);
  const mapData = requireMapData(m, entry);
  return gzipOnSend(edgeRevalidate(await cached(c.req.raw, m.expiresAt, c.executionCtx, async () => {
    const chunk = await windChunk(c.env.BUCKET, m, entry, frame, kind, start, c.executionCtx, c.req.raw.signal, count);
    if (top) return response(chunk.subarray(0, projectTops(chunk, 0, 0, count)), 'application/octet-stream', m.expiresAt, `top-${chunk.etag}`);
    return response(chunk as Uint8Array<ArrayBuffer>, 'application/octet-stream', m.expiresAt, chunk.etag);
  }, mapCacheRepresentation(mapData))));
});

/**
 * `GET …/series`: whether the build has a series copy, the map data stored again with a chunk's forecast hours side by
 * side for downloads, and how it is addressed. 404 for a build without one, which may gain it minutes after it publishes.
 */
get(ROUTES.series, async c => {
  const { entry, manifest: m } = await pinnedBuild(c);
  const mapData = requireMapData(m, entry, noSeries);
  return edgeRevalidate(await cached(c.req.raw, m.expiresAt, c.executionCtx, async () => {
    const { index } = await seriesIndex(c.env.BUCKET, m, entry, c.executionCtx, c.req.raw.signal);
    return json({ frames: index.frames, kinds: index.kinds.map(kind => ({ kind: kind.kind, chunkBytes: kind.chunkBytes, window: kind.window, chunks: kind.pages.reduce((sum, page) => sum + page.count, 0) })) }, m.expiresAt);
  }, mapCacheRepresentation(mapData)));
});
/**
 * `GET …/series/pack?runs=kind:window:first-last,…`: chunks of the build's series copy, each as one window of frames,
 * so a download reads many forecast hours of a tile in one stored range. Bounded as a frame pack is. 404 when the build
 * has no copy or the copy lacks a chunk: the caller reads those frames by frame pack.
 */
app.get(ROUTES.seriesPack.path, async c => {
  const url = new URL(c.req.url);
  query(url, ['runs', 'order']);
  const named = url.searchParams.get('runs') ?? '', list = named.split(','), orderParam = url.searchParams.get('order');
  if (named.length > WIND_PACK_MAX_QUERY_CHARS || list.length > WIND_PACK_MAX_SPANS || (orderParam !== null && orderParam !== 'frame' && orderParam !== 'plane')) fail(400, 'invalid-parameter', 'Invalid series request');
  const order = orderParam === 'plane' ? 'plane' : 'frame';
  const runs = list.map(item => {
    const run = /^(fine|(?:overview|lift)-[1-9][0-9]{0,4}|field-[a-z][a-z0-9-]{0,62}[a-z0-9]):(0|[1-9][0-9]{0,2}):(0|[1-9][0-9]{0,9})(?:-(0|[1-9][0-9]{0,9}))?$/.exec(item);
    const start = run ? Number(run[3]) : -1, end = run ? Number(run[4] ?? run[3]) : -1;
    if (!run || end < start || end - start >= WIND_INDEX_ENTRIES) return fail(400, 'invalid-parameter', 'Invalid series request');
    return { kind: run[1]!, window: Number(run[2]), start, count: end - start + 1 };
  });
  const { entry, manifest: m } = await pinnedBuild(c);
  const mapData = requireMapData(m, entry, noSeries);
  const variant = mapCacheRepresentation(mapData);
  // `order=frame` keeps the cache key of a request that omits `order`.
  const canonical: Record<string, string> = { runs: named };
  if (order === 'plane') canonical.order = 'plane';
  return gzipOnSend(edgeRevalidate(await cached(canonicalRequest(c.req.raw, url, canonical), m.expiresAt, c.executionCtx, async () => {
    const bytes = await seriesChunks(c.env.BUCKET, m, entry, runs, c.executionCtx, c.req.raw.signal, order);
    const tag = await sha256Hex(new TextEncoder().encode(order === 'plane' ? `${named}|plane|${variant}` : `${named}|${variant}`));
    return response(bytes, 'application/octet-stream', m.expiresAt, order === 'plane' ? `series-plane-${tag}` : `series-${tag}`);
  }, variant)));
});
async function liveTile(c: Context<Env>, read: typeof launchTile, version: string) {
  const { manifest: m } = await pinnedBuild(c);
  const tile = { z: requiredParam(c, 'z'), x: requiredParam(c, 'x'), y: requiredParam(c, 'y') };
  return edgeRevalidate(await cached(c.req.raw, m.expiresAt, c.executionCtx, async () => {
    const { bytes, sha256 } = await read(c.env.BUCKET, m, tile, c.executionCtx, c.req.raw.signal);
    return response(bytes, 'application/octet-stream', m.expiresAt, sha256);
  }, version));
}
get(ROUTES.launchHours, async c => {
  const { manifest: m } = await pinnedBuild(c);
  const frame = validateId(requiredParam(c, 'frame')), x = requiredParam(c, 'x'), y = requiredParam(c, 'y');
  return edgeRevalidate(await cached(c.req.raw, m.expiresAt, c.executionCtx,
    () => launchHours(c.env.BUCKET, m, requiredParam(c, 'sites'), frame, x, y, c.executionCtx, c.req.raw.signal), `launch-hours-v1-${PROFILE_DIAGNOSTIC_VERSION}`));
});
get(ROUTES.launches, c => liveTile(c, launchTile, 'launches-v1'));
get(ROUTES.xc, c => liveTile(c, xcTile, 'xc-v1'));

/**
 * The launch history (`@av/contracts/history`): kept runs, a kept run's manifest and its launch tiles, after the build expires.
 * Answers are cached to the end of the UTC hour, keyed by deployment, so a withdrawn run is served for an hour at most.
 */
const kept = (c: Context<Env>, url: URL, params: Record<string, string>, build: (until: number) => Promise<Response>) => {
  const until = historyUntil();
  // Keyed on the query the route reads alone: no other spelling of a request is a second entry, each a miss that lists the bucket.
  return cached(canonicalRequest(c.req.raw, url, params), undefined, c.executionCtx, () => build(until), `history-v1:${c.env.AV_DEPLOYMENT_ID ?? 'local'}:${until}`, until);
};
get(ROUTES.historyRuns, async (c, url) => {
  const model = modelId(c), month = url.searchParams.get('month') ?? undefined;
  return edgeRevalidate(await kept(c, url, month ? { month } : {}, async () => taggedJson(await keptRuns(c.env.BUCKET, model, month, c.executionCtx, c.req.raw.signal))));
});
get(ROUTES.historyRun, async (c, url) => {
  const model = modelId(c), buildId = requiredParam(c, 'buildId');
  return edgeRevalidate(await kept(c, url, {}, async until => json(await keptManifest(c.env.BUCKET, model, buildId, until, c.executionCtx, c.req.raw.signal), undefined, `kept-${buildId}`)));
});
get(ROUTES.historyLaunches, async (c, url) => {
  const model = modelId(c), buildId = requiredParam(c, 'buildId'), tile = { z: requiredParam(c, 'z'), x: requiredParam(c, 'x'), y: requiredParam(c, 'y') };
  return edgeRevalidate(await kept(c, url, {}, async until => {
    const m = await keptManifest(c.env.BUCKET, model, buildId, until, c.executionCtx, c.req.raw.signal);
    const { bytes, sha256 } = await historyTile(c.env.BUCKET, m, until, tile, c.executionCtx, c.req.raw.signal);
    return response(bytes, 'application/octet-stream', undefined, sha256);
  }));
});

get(
  ROUTES.sample,
  async (c, url) => {
    const m = await pinnedManifest(c);
    return serveSample(c.req.raw, c.env.BUCKET, c.executionCtx, m, url);
  }
);

get(
  ROUTES.samples,
  async (c, url) => serveSamples(c.req.raw, c.env.BUCKET, c.executionCtx, await pinnedManifest(c), url)
);

app.get(ROUTES.routePack.path, async c => {
  const url = new URL(c.req.url);
  query(url, ['block', 'day', 'version']);
  return serveRoutePack(c.req.raw, c.env.BUCKET, c.executionCtx, await pinnedManifest(c), url);
});

app.get(ROUTES.routePacks.path, async c => {
  const url = new URL(c.req.url);
  query(url, ['blocks', 'day', 'version']);
  return serveRoutePacks(c.req.raw, c.env.BUCKET, c.executionCtx, await pinnedManifest(c), url);
});

get(
  ROUTES.routeEstimate,
  async (c, url) => {
    const { manifest: m, entry } = await pinnedBuild(c);
    const answer = await serveRouteEstimate(c.req.raw, c.env.BUCKET, c.executionCtx, m, entry, url, c.env.AV_AIRSPACE_URL, {
      series: c.env.AV_ROUTE_SERIES?.split(',').includes(m.model),
      weather: c.env.AV_ROUTE_WEATHER === '*' || c.env.AV_ROUTE_WEATHER?.split(',').includes(m.model)
    }, c.env.ESTIMATE_RATE_LIMITER);
    // Only the Worker cache key includes the airspace release.
    answer.headers.set('cache-control', 'no-store');
    return answer;
  }
);

get(
  ROUTES.profile,
  async (c, url) => {
    const { manifest: m, entry } = await pinnedBuild(c);
    return serveProfile(c.req.raw, c.env.BUCKET, c.executionCtx, m, entry, url);
  }
);

get(
  ROUTES.transect,
  async (c, url) => serveTransect(c.req.raw, c.env.BUCKET, c.executionCtx, await pinnedManifest(c), url)
);

get(ROUTES.ridgeManifest, c => serveRidge(c.req.raw, c.env.BUCKET, c.executionCtx, requiredParam(c, 'build')));
get(ROUTES.ridgeTile, c => serveRidge(c.req.raw, c.env.BUCKET, c.executionCtx, requiredParam(c, 'build'),
  { z: requiredParam(c, 'z'), x: requiredParam(c, 'x'), y: requiredParam(c, 'y') }));

const paletteAssets = new Map<string, { bytes: Uint8Array; etag: string }>();
app.get('/v1/palettes/:asset', async c => {
  const url = new URL(c.req.url);
  query(url, []);
  const match = /^([A-Za-z0-9][A-Za-z0-9._-]{0,127})\.(json|svg)$/.exec(c.req.param('asset'));
  if (!match) fail(400, 'invalid-parameter', 'Invalid palette path');
  const [, id, format] = match;
  if (!isPaletteId(id)) fail(404, 'unknown-palette', 'Unknown palette');
  const key = c.req.param('asset');
  let asset = paletteAssets.get(key);
  if (!asset) {
    const palette = PALETTES[id];
    const bytes = new TextEncoder().encode(format === 'json' ? JSON.stringify(palette) : paletteSvg(palette));
    asset = { bytes, etag: await sha256Hex(bytes) };
    paletteAssets.set(key, asset);
  }
  const expiry = new Date(Date.now() + DAY_MS).toISOString();
  return response(asset.bytes, format === 'json' ? 'application/json; charset=utf-8' : 'image/svg+xml', expiry, asset.etag, false);
});

let openApi: Promise<{ bytes: Uint8Array; etag: string }> | undefined;
app.get(ROUTES.openApi.path, async () => {
  const { bytes, etag } = await (openApi ??= (async () => { const bytes = new TextEncoder().encode(JSON.stringify(openApiDocument)); return { bytes, etag: await sha256Hex(bytes) }; })());
  return response(bytes, 'application/json; charset=utf-8', new Date(Date.now() + 300_000).toISOString(), etag, false);
});
app.get(ROUTES.docs.path, apiDocs);
app.notFound(() => {
  throw new Problem(404, 'not-found', 'Route not found');
});
app.onError(handleError);

return {
  async fetch(request: Request, env: Env['Bindings'], ctx: WaitContext): Promise<Response> {
    const url = new URL(request.url), probing = url.pathname.startsWith(PROBE_PREFIX + '/');
    const start = performance.now();
    const metrics: RequestMetrics = { r2Reads: 0, r2Bytes: 0, cacheHits: 0, coalesced: 0 };
    const complete = (result: Response) => {
      if (probing) {
        result.headers.set('cache-control', 'private, no-store');
        result.headers.set('cloudflare-cdn-cache-control', 'no-store');
        result.headers.set('x-av-probe', '1');
      }
      const finished = performance.now(), elapsed = finished - start;
      const r2WaitMs = r2WaitDuration(metrics, finished);
      // Only verified immutable build objects (`edgeRevalidate`) opt into front caching; point rate limits and discovery run per request.
      if (!result.headers.has('cloudflare-cdn-cache-control')) result.headers.set('cloudflare-cdn-cache-control', 'no-store');
      result.headers.set('x-av-response-cache', metrics.responseCache ?? 'not-applicable');
      const timing = [`worker;dur=${elapsed.toFixed(2)}`];
      if (metrics.admitMs !== undefined) timing.push(`admit;dur=${metrics.admitMs.toFixed(2)}`);
      if (r2WaitMs !== undefined) timing.push(`r2;dur=${r2WaitMs.toFixed(2)}`);
      if (metrics.estimateLookupMs !== undefined) {
        timing.push(`estimate-cache;dur=${metrics.estimateLookupMs.toFixed(2)}`);
        if (metrics.latticeMs !== undefined) timing.push(`lattice;dur=${metrics.latticeMs.toFixed(2)}`);
        if (metrics.airspaceMs !== undefined) timing.push(`airspace;dur=${metrics.airspaceMs.toFixed(2)}`);
        if (metrics.solveMs !== undefined) timing.push(`solve;dur=${metrics.solveMs.toFixed(2)}`);
        if (metrics.seriesSelections) timing.push('series');
        if (metrics.routeWeather) timing.push('route-weather');
      }
      result.headers.set('server-timing', timing.join(', '));
      for (const [name, value] of Object.entries({
        'r2-reads': metrics.r2Reads, 'r2-bytes': metrics.r2Bytes, 'cache-hits': metrics.cacheHits, coalesced: metrics.coalesced,
        ...(metrics.admitR2Reads !== undefined ? { 'admit-r2-reads': metrics.admitR2Reads } : {}),
        ...(metrics.admitR2Bytes !== undefined ? { 'admit-r2-bytes': metrics.admitR2Bytes } : {})
      })) {
        result.headers.set(`x-av-${name}`, String(value));
      }
      const aborted = request.signal.aborted;
      if (env.AV_REQUEST_METRICS === 'true' || (!aborted && result.status >= 500)) {
        const method = ['GET', 'HEAD', 'OPTIONS', 'POST'].includes(request.method) ? request.method : 'other';
        console.log(JSON.stringify({ event: 'api-request', deploymentId: env.AV_DEPLOYMENT_ID, method,
          status: result.status, elapsedMs: Math.round(elapsed * 100) / 100, route: 'unmatched', responseCache: 'not-applicable', ...metrics, r2WaitMs,
          ...(aborted ? { aborted: true } : {}) }));
      }
      return result;
    };
    const reject = (problem: Problem, extra?: Record<string, string>) => {
      metrics.problemCode = problem.code;
      return finish(request, problemResponse(problem, extra, false));
    };
    const isClientErrorRoute = !probing && url.pathname === ROUTES.clientError.path;
    if (request.method === 'OPTIONS') {
      return complete(new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': isClientErrorRoute ? 'POST, OPTIONS' : 'GET, HEAD, OPTIONS',
          'access-control-allow-headers': isClientErrorRoute ? 'Content-Type' : 'If-None-Match',
          'access-control-max-age': '86400'
        }
      }));
    }
    if (isClientErrorRoute) {
      if (request.method !== 'POST') {
        return complete(reject(new Problem(405, 'method-not-allowed', 'Only POST is supported'), { allow: 'POST, OPTIONS' }));
      }
    } else if (request.method !== 'GET' && request.method !== 'HEAD') {
      return complete(reject(new Problem(405, 'method-not-allowed', 'Only GET and HEAD are supported'), { allow: 'GET, HEAD, OPTIONS' }));
    }
    if (request.url.length > 16 * 1024 || url.pathname.includes('%')) {
      return complete(reject(new Problem(400, 'invalid-parameter', 'Request URL exceeds its budget or uses noncanonical path encoding')));
    }
    if (['/docs', '/openapi.json'].includes(url.pathname) && url.search) {
      metrics.route = url.pathname;
      return complete(reject(unknownQuery(url.searchParams.keys().next().value ?? '')));
    }
    let req = request.method === 'HEAD' ? new Request(request, { method: 'GET' }) : request;
    if (!probing && request.headers.get('authorization')?.startsWith('AV-Probe ')) {
      return complete(reject(new Problem(404, 'not-found', 'Route not found')));
    }
    // Isolate caches are keyed by bucket. A probe reads fresh objects and never warms a public cache.
    if (probing) {
      url.pathname = url.pathname.slice(PROBE_PREFIX.length);
      if (request.method !== 'GET' || !request.headers.get('authorization')?.startsWith('AV-Probe ') ||
        !/^\/v1\/models\/[^/]+\/runs\/[^/]+/.test(url.pathname)) {
        return complete(reject(new Problem(404, 'not-found', 'Route not found')));
      }
      req = new Request(url, { headers: request.headers, signal: request.signal });
      const bucket = env.BUCKET;
      env = { ...env, AV_RESPONSE_CACHE: 'off', BUCKET: new Proxy(bucket, {
        get(target, key) {
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        }
      }) };
    }
    const responseCacheEnabled = env.AV_RESPONSE_CACHE !== 'off';
    const pointerCopy = responseCacheEnabled ? (ctx as { exports?: { PointerCopy?: Fetcher } }).exports?.PointerCopy : undefined;
    const observed = { waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise), metrics, cacheOrigin: url.origin, responseCacheEnabled, pointerCopy };
    let result: Response;
    try { result = boundResponse(finish(request, await app.fetch(req, env, observed as unknown as Parameters<typeof app.fetch>[2]))); }
    catch (error) {
      const canceled = canceledRequest(request, error);
      result = canceled ? finish(request, canceled) : reject(asProblem(error));
    }
    return complete(result);
  }
};

}
export { PointerCopy } from './pointer-copy';
export default createApp();
