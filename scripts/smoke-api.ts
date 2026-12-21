import { DEFAULT_PROBE_TIMEOUT_MS, healthSchema, MAX_PROVENANCE_BYTES, maxProfileFrames, parseFrameProvenance, parseProvenance,
  renderedFrames, renderedLayers, sameJsonValue, WEATHER_LAYER_IDS, type Health, type LayerId, type ManifestV5 } from '@av/contracts';
import { WIND_FRAME_LIMIT, parseWindFrame, validateOverviewMode } from '@av/contracts/wind-data';
import { ApiClient, ApiError, InvalidApiResponseError, type ApiClientMetric, type PinnedBuild } from '@av/client';
import { decodePackedWindChunk } from '@av/forecast/wind';
import { PRODUCTS } from '@av/contracts/models';
import pRetry from 'p-retry';
import * as z from 'zod';
import { readBoundedBody } from '../apps/batch/src/http-body.js';
import { connectFailure } from '../apps/batch/src/retriable.js';
import { UNREADABLE_MAP_DATA } from '../apps/api/src/problem.js';
import { setTimeout as delay } from 'node:timers/promises';
import { ALLOWANCE_SPENT } from '../apps/mcp/src/budget.js';

function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** Shared by the deployment and hourly probes; abort deadlines remain active while reading. */
export const readResponseBytes = (response: Response, limit = 1024 * 1024): Promise<Uint8Array> =>
  readBoundedBody(response, limit, reason => new Error(`Response body ${reason}`));

export interface RetryOptions { retries?: number; delayMs?: number; signal?: AbortSignal }
export async function retryProbe(label: string, check: () => Promise<void>, options: RetryOptions = {}): Promise<void> {
  try {
    await pRetry(async () => {
      try { await check(); }
      catch (error) { throw new Error(error instanceof Error ? error.message : String(error), { cause: error }); }
    }, { retries: options.retries ?? 12, minTimeout: options.delayMs ?? 5000, factor: 1, signal: options.signal });
  } catch (error) {
    options.signal?.throwIfAborted();
    throw new Error(`${label} verification failed: ${(error as Error).message}`, { cause: error });
  }
}

function readHealth(response: Response): Promise<Health> {
  return readResponseBytes(response, 16 * 1024).then(bytes => healthSchema.parse(JSON.parse(new TextDecoder().decode(bytes))));
}

export function validateHealthContract(health: Health, expectedDeploymentId?: string): void {
  invariant(health.ok, '/healthz did not return ok:true');
  if (expectedDeploymentId !== undefined) {
    invariant(expectedDeploymentId.length > 0 && health.deploymentId === expectedDeploymentId, '/healthz did not return the expected Worker deployment marker');
  }
}

/** The deployed API's `/healthz`, read until it answers or `retries` run out. */
export async function apiHealth(baseUrl: URL, options: RetryOptions & { fetchImpl?: typeof fetch } = {}): Promise<Health> {
  let health: Health | undefined;
  await retryProbe('/healthz', async () => {
    const response = await (options.fetchImpl ?? fetch)(new URL('/healthz', baseUrl), { headers: { accept: 'application/json' }, cache: 'no-store', signal: probeSignal(options.signal) });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`status ${response.status}`); }
    health = await readHealth(response);
  }, options);
  return health!;
}

export interface WorkerReadinessOptions extends RetryOptions {
  url: string; expectedDeploymentId?: string; fetchImpl?: typeof fetch; timeoutMs?: number;
}
const probeSignal = (signal?: AbortSignal, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS): AbortSignal =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);

export async function verifyWorkerReadiness(options: WorkerReadinessOptions): Promise<void> {
  await retryProbe('Worker readiness', async () => {
    const response = await (options.fetchImpl ?? fetch)(options.url, {
      headers: { accept: 'application/json' }, signal: probeSignal(options.signal, options.timeoutMs)
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`status ${response.status}`); }
    validateHealthContract(await readHealth(response), options.expectedDeploymentId);
  }, options);
}

type SamplePayload = Awaited<ReturnType<ApiClient['sample']>>;

const SAMPLE_CANDIDATES = [[40.5, 44.5], [50, 10], [39, -98]] as const;

function sampleCandidates(manifest: ManifestV5): Array<readonly [number, number]> {
  const [west, south, east, north] = manifest.descriptors.bounds;
  const candidates: Array<readonly [number, number]> = [[(south + north) / 2, (west + east) / 2], ...SAMPLE_CANDIDATES];
  return candidates.filter(([lat, lon], index) => lat >= south && lat <= north && lon >= west && lon <= east
    && candidates.findIndex(([otherLat, otherLon]) => otherLat === lat && otherLon === lon) === index);
}

export async function coveredPoint(client: ApiClient, build: PinnedBuild, layers: readonly LayerId[], signal?: AbortSignal) {
  const frame = build.manifest.frames[0]!.id;
  for (const [lat, lon] of sampleCandidates(build.manifest)) {
    const payload = await client.sample(build, { lat, lon, frames: [frame], layers, signal });
    if (payload.frames.some(frame => layers.some(layer => {
      const value: SamplePayload['frames'][number]['layers'][string] | undefined = frame.layers[layer];
      return value && value.status !== 'outside-domain';
    }))) return { lat, lon };
  }
  throw new Error(`Sample probe did not reach output coverage for ${layers.join(',')}`);
}

async function probeSamples(client: ApiClient, build: PinnedBuild, signal?: AbortSignal, firstOnly = false): Promise<void> {
  const { manifest } = build, frames = manifest.frames.map(frame => frame.id);
  const sample = (lat: number, lon: number, layers: readonly LayerId[], selection: 'all' | readonly string[]) =>
    client.sample(build, { lat, lon, frames: selection, layers, signal });
  for (const surface of manifest.surfaces) {
    invariant(surface.layers.length > 0, `Surface ${surface.id} has no layers`);
    const point = await coveredPoint(client, build, surface.layers, signal);
    if (firstOnly) {
      if (surface.kind === 'native' && surface.profiles) {
        const payload = await client.profile(build, { ...point, frames: [frames[0]], layers: surface.layers, signal });
        if (payload.cell === null || payload.frames[0].profile.status !== 'valid' || !payload.frames[0].profile.levels.length) throw new InvalidApiResponseError('Covered native profile has no levels');
      }
      continue;
    }
    const available = surface.kind === 'fine' ? renderedFrames(manifest).map(frame => frame.id) : frames;
    const pageSize = Math.floor(manifest.descriptors.maxSampleValues / surface.layers.length);
    invariant(pageSize > 0, 'Surface layers exceed the point value budget');
    for (let start = 0; start < available.length; start += pageSize) await sample(point.lat, point.lon, surface.layers, available.slice(start, start + pageSize));
    if (available.length === frames.length && frames.length <= pageSize) await sample(point.lat, point.lon, surface.layers, 'all');
    if (surface.kind === 'native' && surface.profiles) {
      const profilePage = Math.max(1, maxProfileFrames(surface.profiles.levelCount, surface.layers.length));
      for (let start = 0; start < frames.length; start += profilePage) {
        const payload = await client.profile(build, { ...point, frames: frames.slice(start, start + profilePage), layers: surface.layers, signal });
        invariant(payload.cell !== null && payload.frames.some(frame => frame.profile.status === 'valid' && frame.profile.levels.length > 0), 'Covered native profile probe found no atmospheric levels');
      }
      await client.samples(build, { points: [point, point], frames: [frames.at(-1)!], layers: surface.layers, signal });
    }
  }
}

export async function probeWeatherScalars(client: ApiClient, build: PinnedBuild, signal?: AbortSignal): Promise<void> {
  const weatherLayers = WEATHER_LAYER_IDS.filter(layer => build.manifest.layers.includes(layer));
  if (!(['precip-rate', 'cloud-cover-total', 'cape-jkg'] as const).every(layer => weatherLayers.includes(layer))) return;
  for (const layer of weatherLayers) {
    const definition = build.manifest.descriptors.layers[layer]?.definition;
    if (!definition) continue;
    invariant(definition.version === 1 && definition.id.length > 0, `Weather definition for ${layer} is incomplete`);
  }
  const point = await coveredPoint(client, build, weatherLayers, signal);
  const payload = await client.fieldSeries(build, { ...point, layers: [...weatherLayers], signal });
  for (const frame of payload.frames) {
    for (const layer of weatherLayers) {
      const sample = frame.layers[layer];
      invariant(sample, `Weather sample omitted ${layer}`);
      if (sample.status === 'valid') invariant(typeof sample.value === 'number', `${layer} valid sample has no number`);
      else invariant(sample.value === null, `${layer} ${sample.status} sample has a number`);
    }
  }
}

const retainedRunsSchema = z.object({ retained: z.array(z.object({ buildId: z.string() })) });

const measuredRoutes = ['latest', 'sample', 'samples', 'profile', 'tile', 'provenance'] as const;
type MeasuredRoute = typeof measuredRoutes[number];
export interface ProbeReading {
  status: number; elapsedMs: number; responseCache?: string; r2Reads?: number; r2Bytes?: number;
  edgeCache?: string; ageSeconds?: number;
  serverTimingMs?: Partial<Record<'worker' | 'admit' | 'r2', number>>;
}

function headerCount(response: Response, name: string): number | undefined {
  const raw = response.headers.get(name);
  const value = raw !== null && /^\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(value) ? value : undefined;
}

function isWebp(bytes: Uint8Array): boolean {
  const decoder = new TextDecoder();
  return bytes.length >= 25 && decoder.decode(bytes.subarray(0, 4)) === 'RIFF'
    && decoder.decode(bytes.subarray(8, 12)) === 'WEBP';
}

function requestReading(path: string, response: Response, startedAt: number): [MeasuredRoute, ProbeReading] | undefined {
  const name = path.startsWith('/tiles/') ? 'tile' : path.slice(path.lastIndexOf('/') + 1);
  const route = measuredRoutes.find(route => route === name);
  if (!route) return;
  const cache = response.headers.get('x-av-response-cache');
  const edgeCache = response.headers.get('cf-cache-status');
  // Reused tile headers describe the original fill; other routes still run inside the Worker.
  const reusedTile = route === 'tile' && cache === 'not-applicable'
    && ['HIT', 'STALE', 'UPDATING', 'REVALIDATED'].includes(edgeCache ?? '');
  const timings = (response.headers.get('server-timing') ?? '').matchAll(/(?:^|,)\s*(worker|admit|r2);dur=(\d+(?:\.\d+)?)(?=\s*(?:,|$))/g);
  const serverTimingMs = Object.fromEntries(Array.from(timings, ([, name, value]) => [name, Number(value)]).filter(([, value]) => Number.isFinite(value)));
  return [route, { status: response.status, elapsedMs: Math.round((performance.now() - startedAt) * 100) / 100,
    responseCache: cache && ['hit', 'miss', 'bypass', 'not-applicable'].includes(cache) ? cache : undefined,
    edgeCache: edgeCache ?? undefined, ageSeconds: headerCount(response, 'age'),
    r2Reads: reusedTile ? undefined : headerCount(response, 'x-av-r2-reads'), r2Bytes: reusedTile ? undefined : headerCount(response, 'x-av-r2-bytes'),
    ...(!reusedTile && Object.keys(serverTimingMs).length ? { serverTimingMs } : {}) }];
}

function decodePublished<T>(decode: () => T): T {
  try { return decode(); }
  catch (error) { throw new InvalidApiResponseError(String(error)); }
}

const UNREADABLE = new Set<string>(Object.values(UNREADABLE_MAP_DATA));

/** One live serving check for deployment and monitoring, pinned to a single immutable build. */
export async function probeApi(options: {
  baseUrl: string; model: string; expectedDeploymentId?: string; requireLive?: boolean;
  /** A signed publication check reads the exact immutable run before it enters discovery. */
  candidate?: string;
  /** `/healthz` retries before the first route; a caller with its own retry loop passes 0 to see each failure. */
  readinessRetries?: number;
  expectedBuild?: Pick<ManifestV5, 'buildId' | 'frames' | 'layers'> & Partial<Pick<ManifestV5, 'mapData'>>; signal?: AbortSignal;
  fetchImpl?: typeof fetch; now?: () => number; observeManifest?: (manifest: ManifestV5) => void;
  observeProbe?: (route: MeasuredRoute, reading: ProbeReading) => void;
  observeClient?: (metric: ApiClientMetric) => void;
  /** A deployment that changes the map-data format meets builds published in the old one until each model's next cycle. */
  allowSupersededMapData?: boolean;
}): Promise<ManifestV5> {
  const baseUrl = options.baseUrl.replace(/\/+$/, ''), request = options.fetchImpl ?? fetch;
  const fetchImpl: typeof fetch = options.observeProbe ? async (input, init) => {
    const startedAt = performance.now(), response = await request(input, init);
    const observation = requestReading(new URL(input instanceof Request ? input.url : input).pathname, response, startedAt);
    if (observation) options.observeProbe!(...observation);
    return response;
  } : request;
  if (!options.candidate) await verifyWorkerReadiness({ url: `${baseUrl}/healthz`, expectedDeploymentId: options.expectedDeploymentId, fetchImpl, signal: options.signal, retries: options.readinessRetries });
  const get = async (path: string, accept: string, limit?: number) => {
    const response = await fetchImpl(`${baseUrl}${path}`, { headers: { accept }, cache: 'no-store', signal: probeSignal(options.signal) });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`${response.status} ${path}`); }
    return { response, bytes: await readResponseBytes(response, limit) };
  };
  const json = async (path: string, limit?: number): Promise<unknown> => JSON.parse(new TextDecoder().decode((await get(path, 'application/json', limit)).bytes));
  const client = new ApiClient({ baseUrl, fetchImpl, requestTimeoutMs: DEFAULT_PROBE_TIMEOUT_MS, now: options.now, onMetric: options.observeClient });
  let build: PinnedBuild;
  if (options.candidate) {
    build = await client.run(options.model, options.candidate, { signal: options.signal });
  } else {
    const { models } = await client.catalogResponse({ signal: options.signal });
    invariant(models.some(item => item.model === options.model && item.available), `Catalog reports no publication for ${options.model}`);
    build = await client.latest(options.model, { requireLive: options.requireLive ?? true, signal: options.signal });
  }
  const { manifest } = build, frame = manifest.frames[0].id;
  if (options.expectedBuild) {
    invariant(manifest.buildId === options.expectedBuild.buildId, 'Latest API build has not reached the published build');
    invariant(sameJsonValue(manifest.frames, options.expectedBuild.frames) && sameJsonValue(manifest.layers, options.expectedBuild.layers), 'Published frame or layer listing differs from the API');
    if ('mapData' in options.expectedBuild) {
      invariant(manifest.mapData?.sha256 === options.expectedBuild.mapData?.sha256 && manifest.mapData?.bytes === options.expectedBuild.mapData?.bytes, 'Published numeric wind reference differs from the API');
    }
  }
  options.observeManifest?.(manifest);
  if (!options.candidate) {
    const runs = retainedRunsSchema.parse(await json(`/v1/models/${options.model}/runs`));
    invariant(runs.retained.some(item => item.buildId === manifest.buildId), '/runs omitted the latest build');
  }
  await probeSamples(client, build, options.signal, Boolean(options.candidate));
  if (!options.candidate) await probeWeatherScalars(client, build, options.signal);
  const provenancePath = `/v1/models/${options.model}/runs/${manifest.buildId}/provenance`;
  const index = await json(provenancePath, MAX_PROVENANCE_BYTES);
  const provenance = decodePublished(() => parseProvenance(index, manifest));
  const reference = provenance.frames[0]!;
  const receipt = await json(`${provenancePath}?frame=${encodeURIComponent(reference.frame)}`, reference.bytes);
  decodePublished(() => parseFrameProvenance(receipt, manifest, manifest.frames[0]!));
  const tileLayer = renderedLayers(manifest.layers, manifest.descriptors.layers)[0];
  if (tileLayer) {
    const { response, bytes } = await get(`/tiles/${options.model}/${manifest.buildId}/${tileLayer}/${frame}/0/0/0.webp`, 'image/webp');
    invariant(response.headers.get('content-type') === 'image/webp', 'tile did not return image/webp');
    invariant(response.headers.get('access-control-allow-origin') === '*', 'tile omitted CORS');
    if (!options.candidate) invariant(response.headers.get('cache-control')?.includes('max-age='), 'tile omitted bounded cache-control');
    if (!isWebp(bytes)) throw new InvalidApiResponseError('tile body is not WebP');
  } else {
    invariant(manifest.mapData, 'Publication has no rendered layer or map-data');
  }
  if (manifest.mapData) {
    const dataBase = `/v1/models/${options.model}/runs/${manifest.buildId}/data/${frame}`;
    const reply = await fetchImpl(`${baseUrl}${dataBase}`, { headers: { accept: 'application/json' }, cache: 'no-store', signal: probeSignal(options.signal) });
    if (options.allowSupersededMapData && reply.status === 503) {
      const problem = await reply.json().catch(() => null) as { title?: string; detail?: string } | null;
      // Only a descriptor this Worker cannot parse is an older or newer format; digest, identity and grid faults fail the gate.
      if (problem?.title === 'publication-invalid' && UNREADABLE.has(problem.detail ?? '')) {
        console.warn(`Deployment warning: ${options.model} build ${manifest.buildId} has map data this Worker cannot read; numeric wind and the lift map wait for its next build`);
        return manifest;
      }
      throw new Error(`503 ${dataBase}`);
    }
    if (!reply.ok) { await reply.body?.cancel(); throw new Error(`${reply.status} ${dataBase}`); }
    const raw = await readResponseBytes(reply, WIND_FRAME_LIMIT);
    const descriptor = decodePublished(() => parseWindFrame(raw));
    const coarse = descriptor.overview?.at(-1);
    const chunk = await get(`${dataBase}/${coarse ? `overview-${coarse.stride}` : 'wind'}/0`, 'application/octet-stream');
    if (!chunk.bytes.byteLength) throw new InvalidApiResponseError('wind chunk probe returned empty payload');
    if (options.candidate) decodePublished(() => {
      if (coarse) return validateOverviewMode(chunk.bytes);
      const wind = decodePackedWindChunk(chunk.bytes);
      invariant(wind.count === descriptor.tileSize ** 2 && wind.levels === descriptor.levels, 'Invalid wind dimensions');
    });
  }
  return manifest;
}

async function verifyTileCache(baseUrl: string, manifest: ManifestV5, request: typeof fetch, signal?: AbortSignal): Promise<void> {
  const layer = renderedLayers(manifest.layers, manifest.descriptors.layers)[0];
  if (!layer) return;
  const url = `${baseUrl}/tiles/${manifest.model}/${manifest.buildId}/${layer}/${manifest.frames[0].id}/0/0/0.webp`;
  await retryProbe('Tile edge cache', async () => {
    // An ordinary GET allows the front cache to fill; cache:no-store sends bypass directives.
    const response = await request(url, { headers: { accept: 'image/webp' }, signal: probeSignal(signal) });
    const bytes = await readResponseBytes(response);
    invariant(response.status === 200 && response.headers.get('content-type') === 'image/webp'
      && isWebp(bytes), 'Tile edge cache returned an invalid tile');
    invariant(response.headers.get('cf-cache-status') === 'HIT'
      && headerCount(response, 'age') !== undefined
      && response.headers.get('x-av-response-cache') === 'not-applicable',
    'Tile was not served by the front cache');
  }, { retries: 2, delayMs: 1000, signal });
}

/**
 * Deployment checks every registered model. The catalog names the Worker deployment that built it, so an
 * old isolate still answering after /healthz reports the new deployment is retried, not mistaken for a
 * missing model. Once the expected deployment answers, a registered model it omits fails the check. A
 * model without a servable publication (absent, expired, invalid or incomplete) is a forecast-data problem
 * the health monitor reports, so it only warns here, unless the model was available before the deploy
 * (`availableBefore`, with each build's expiry): losing it then is the deploy's regression, unless that build has expired since. An environment with no publication before
 * the deploy may deploy with none, so a new environment can deploy first and publish after. Worker readiness,
 * the catalog contract and every published model's serving path stay strict.
 */
export async function verifyApiDeployment(options: {
  baseUrl: string; expectedDeploymentId: string; availableBefore: ReadonlyMap<string, string | undefined>; signal?: AbortSignal; fetchImpl?: typeof fetch;
  catalogRetries?: number; catalogRetryDelayMs?: number;
}): Promise<void> {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  await verifyWorkerReadiness({ ...options, url: `${baseUrl}/healthz` });
  const client = new ApiClient({ baseUrl, fetchImpl: options.fetchImpl, requestTimeoutMs: DEFAULT_PROBE_TIMEOUT_MS });
  const retries = options.catalogRetries ?? 24;
  let catalog: Awaited<ReturnType<ApiClient['catalog']>>;
  for (let attempt = 0; ; attempt++) {
    const response = await client.catalogResponse({ signal: options.signal });
    catalog = response.models;
    if (!options.expectedDeploymentId || response.deploymentId === options.expectedDeploymentId) break;
    invariant(attempt < retries, `Catalog was still served by deployment ${response.deploymentId ?? '(unmarked)'}, not ${options.expectedDeploymentId}`);
    console.log(`Deployment: catalog served by ${response.deploymentId ?? 'an unmarked Worker'}; waiting for the new Worker version`);
    await delay(options.catalogRetryDelayMs ?? 5000, undefined, { signal: options.signal });
  }
  invariant(new Set(catalog.map(entry => entry.model)).size === catalog.length, 'Catalog repeats a forecast model');
  const omitted = PRODUCTS.map(product => product.modelId).filter(model => !catalog.some(entry => entry.model === model));
  invariant(omitted.length === 0, `Catalog from the expected deployment omits registered forecast model ${omitted.join(', ')}`);
  const published = PRODUCTS.filter(product => {
    const entry = catalog.find(entry => entry.model === product.modelId)!;
    if (entry.available) return true;
    const reason = entry.error ?? 'unknown error';
    if (product.upstream.protocol === 'wrf-zarr-v3' && (reason === 'publication-unavailable' || reason === 'not-retained')) {
      console.log(`Deployment: ${product.modelId} has no active publication (${reason}); awaiting an external forecast cycle`);
    } else {
      console.warn(`Deployment warning: catalog reports no publication for ${product.modelId} (${reason}); skipping its serving probe`);
    }
    return false;
  });
  const lost = [...options.availableBefore].filter(([model, expiresAt]) => !published.some(product => product.modelId === model) &&
    !(expiresAt && Date.parse(expiresAt) <= Date.now())).map(([model]) => model);
  invariant(lost.length === 0, `Deployment lost the publication of ${lost.join(', ')}, available before it`);
  if (published.length === 0) console.log('Deployment: no model has a publication yet; publish forecasts to this environment next');
  for (const product of published) {
    const manifest = await probeApi({ ...options, baseUrl, model: product.modelId, allowSupersededMapData: true });
    await verifyTileCache(baseUrl, manifest, options.fetchImpl ?? fetch, options.signal);
  }
}

/**
 * Each available model's build expiry, from the catalog before a deploy, read up to `retries` more times. When it cannot
 * answer, `required` fails; otherwise no model is held to its earlier availability.
 */
export async function availableModels(options: { baseUrl: string; signal?: AbortSignal; fetchImpl?: typeof fetch; required?: boolean; retries?: number; delayMs?: number }): Promise<Map<string, string | undefined>> {
  const client = new ApiClient({ baseUrl: options.baseUrl.replace(/\/+$/, ''), fetchImpl: options.fetchImpl, requestTimeoutMs: DEFAULT_PROBE_TIMEOUT_MS, retryDelayMs: options.delayMs });
  try {
    const { models } = await pRetry(() => client.catalogResponse({ signal: options.signal }), { retries: options.retries ?? 3, minTimeout: options.delayMs ?? 5000, factor: 1, signal: options.signal });
    return new Map(models.filter(entry => entry.available).map(entry => [entry.model, entry.expiresAt]));
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (options.required) throw new Error(`Deployment: the catalog before the deploy did not answer (${String(error)})`, { cause: error });
    console.warn(`Deployment: no catalog before the deploy (${String(error)}); no model is held to its earlier availability`);
    return new Map();
  }
}

/** The serving check ran out of time and every finished try failed only on reach: a timeout, a connection that never opened, or the sample rate limit. */
export class ServingSlow extends Error {}
function slowFailure(error: unknown): boolean {
  // retryProbe wraps each failure; the original sits on the cause chain.
  for (let link = error, depth = 0; depth < 5 && link instanceof Error; depth++, link = link.cause) {
    if (link instanceof ApiError) return link.status === 408 || link.code === 'rate-limit-exceeded';
    if ((link instanceof TypeError && connectFailure(link)) || link.name === 'TimeoutError' || link.name === 'AbortError') return true;
  }
  return false;
}

export async function verifyPublishedForecast(options: RetryOptions & { baseUrl: string; manifest: Pick<ManifestV5, 'model' | 'buildId' | 'frames' | 'layers'> & Partial<Pick<ManifestV5, 'mapData'>>; fetchImpl?: typeof fetch }): Promise<void> {
  const signal = probeSignal(options.signal, 60_000);
  const failures: unknown[] = [];
  try {
    await retryProbe('Published forecast', async () => {
      try { await probeApi({ baseUrl: options.baseUrl, model: options.manifest.model, expectedBuild: options.manifest, fetchImpl: options.fetchImpl, signal, readinessRetries: 0 }); }
      catch (error) { failures.push(error); throw error; }
    }, { ...options, signal });
  } catch (error) {
    if (options.signal?.aborted || !signal.aborted) throw error;
    // The deadline's own abort cuts the last try short; the try before it says why the check never passed.
    const deadline = (failure: unknown): boolean => failure === signal.reason || (failure instanceof Error && failure.cause !== undefined && deadline(failure.cause));
    const last = failures.findLast(failure => !deadline(failure)) ?? failures.at(-1), message = `Published forecast verification timed out${last === undefined ? '' : `; last try: ${String(last)}`}`;
    throw failures.every(slowFailure) ? new ServingSlow(message, { cause: error }) : new Error(message, { cause: error });
  }
}

/** The tools a deployed MCP Worker must list; `apps/mcp/src/server.ts` registers them. */
const MCP_TOOLS = ['catalog', 'column', 'point', 'resolve'] as const;

/** One JSON-RPC result from the MCP endpoint, read from a JSON body or the first SSE `data:` line. */
async function mcpCall(origin: string, method: string, params: Record<string, unknown>, options: { fetchImpl?: typeof fetch; signal?: AbortSignal }): Promise<Record<string, unknown>> {
  const response = await (options.fetchImpl ?? fetch)(new URL('/mcp', origin), {
    method: 'POST', cache: 'no-store', signal: probeSignal(options.signal, 60_000),
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
  const text = new TextDecoder().decode(await readResponseBytes(response));
  if (!response.ok) throw new Error(`${method} status ${response.status}`);
  const body = response.headers.get('content-type')?.includes('text/event-stream') ? /^data: (.*)$/m.exec(text)?.[1] ?? '' : text;
  const message = z.object({ result: z.record(z.string(), z.unknown()) }).safeParse(JSON.parse(body));
  if (!message.success) throw new Error(`${method} returned no result`);
  return message.data.result;
}

/** Probe the deployed forecast API and the Pages catalogue through MCP. A spent allowance passes. */
export async function verifyMcpDeployment(options: RetryOptions & { origin: string; expectedDeploymentId: string; fetchImpl?: typeof fetch }): Promise<void> {
  await retryProbe('MCP Worker', async () => {
    const health = await (options.fetchImpl ?? fetch)(new URL('/healthz', options.origin), { cache: 'no-store', signal: probeSignal(options.signal) });
    const deployment = z.object({ deploymentId: z.string().nullable() }).safeParse(health.ok ? JSON.parse(new TextDecoder().decode(await readResponseBytes(health))) : null);
    if (deployment.data?.deploymentId !== options.expectedDeploymentId) throw new Error(`health does not name deployment ${options.expectedDeploymentId}`);
    const listed = z.object({ tools: z.array(z.object({ name: z.string() })) }).parse(await mcpCall(options.origin, 'tools/list', {}, options));
    const missing = MCP_TOOLS.filter(name => !listed.tools.some(tool => tool.name === name));
    if (missing.length) throw new Error(`tools missing: ${missing.join(', ')}`);
    for (const params of [
      { name: 'point', arguments: { lat: 39, lon: -98, days: 1 } },
      { name: 'resolve', arguments: { name: 'Queenstown', country: 'NZ' } }
    ]) {
      const result = await mcpCall(options.origin, 'tools/call', params, options);
      const call = z.object({ isError: z.boolean().optional(), content: z.array(z.object({ text: z.string().optional() })) }).parse(result);
      if (call.isError) {
        const text = call.content[0]?.text ?? '';
        if (text.includes(ALLOWANCE_SPENT)) return;
        throw new Error(`${params.name} failed: ${text.slice(0, 200)}`);
      }
      if (params.name === 'resolve') {
        const { candidates } = z.object({ candidates: z.array(z.object({ name: z.string(), kind: z.string() })) }).parse(result.structuredContent);
        invariant(candidates.some(c => c.kind === 'town' && c.name === 'Queenstown'), 'resolve missed Queenstown');
      }
    }
  }, options);
}
