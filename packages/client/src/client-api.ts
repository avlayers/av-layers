import { latestManifestPath, routePackPath, runPath } from '@av/contracts/paths';
import { RollbackHistory } from './client-rollback.ts';
import { retryAttempt, retryDelayMs, waitForRetry } from './client-retry.ts';
import { DEFAULT_REQUEST_TIMEOUT_MS, isTransientStatus } from '@av/contracts/format';
import { gridToGeographic } from '@av/contracts/geometry';
import { isConvergenceLayer, SUPPORT_MASK, type LayerId } from '@av/contracts/layers';
import { clientCatalogSchema, clientLatestSchema, getProvenanceReference, sampleResponseV5Schema, type CatalogModelEntry, type ModelId } from '@av/contracts/publication';
import { projectClientManifest, projectKnownResponse } from '@av/contracts/manifest-client';
import { decodeRoutePack, routePackMatches, MAX_ROUTE_PACK_BYTES, type RoutePack } from '@av/contracts/route-pack';
import { estimateProfileResponseBytes, MAX_POINT_RESPONSE_BYTES, MAX_SAMPLE_POINTS, multiPointSampleResponseSchema, sampleEchoMatches,
  launchHoursResponseSchema, profileResponseSchema, type LaunchHoursResponse, type MultiPointSampleResponse, type ProfileResponse } from '@av/contracts/point-products';
import type { GeoPoint, PinnedBuild, SamplePayload, PointSeriesLoader, PointTerrain } from './client-types.ts';
import { createPointSeriesLoader, fieldSeriesPages, pointSelection } from './client-point.ts';
import { InvalidApiResponseError, readBoundedBody } from './client-body.ts';
import { PointTerrainCache } from './client-point-terrain.ts';
import type { PreparationBudget, PreparationLease } from './client-preparation-budget.ts';
import type { RequestPriority } from './client-request-scheduler.ts';
import { ForecastCapacityError, schedulerTransport } from './client-request-scheduler.ts';

const JSON_PARSED_ESTIMATE_PER_BYTE = 16;
const JSON_UTF16_BYTES_PER_BYTE = 2;
const DEVICE_HEADER = 'x-av-device';
/** Matches the API's transient 503 `Retry-After: 1` interval when a catalog model failed a storage read. */
const CATALOG_STORAGE_RETRY_MS = 1_000;

/** Shared request whose priority can rise while queued, streaming or awaiting retry. */
export interface RequestDemand {
  priority: RequestPriority;
  promote?(): void;
}

interface RequestOptions {
  signal?: AbortSignal;
  /** Scheduler and budget class; speculative warming passes `background`. */
  priority?: RequestPriority | RequestDemand;
}

interface SampleRequest extends RequestOptions {
  lat: number;
  lon: number;
  /** Defaults to the first published frame. */
  frames?: 'all' | readonly string[];
  layers?: readonly LayerId[];
  now?: number;
}

interface MultiPointSampleRequest extends Omit<SampleRequest, 'lat' | 'lon'> {
  points: readonly GeoPoint[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    detail: string,
    readonly retryAfterMs = 0
  ) {
    super(detail);
    this.name = 'ApiError';
  }
}

export class ExpiredBuildError extends Error {
  constructor(readonly expiresAt: string) {
    super(`Build expired at ${expiresAt}`);
    this.name = 'ExpiredBuildError';
  }
}

export { InvalidApiResponseError };

/** Whether `error` says a requested run is gone (expired or no longer retained), as `run()` reports it. */
export const isGoneRun = (error: unknown): boolean =>
  error instanceof ExpiredBuildError || (error instanceof ApiError && error.status === 404 && error.code === 'not-retained');

interface ApiClientOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  budget?: PreparationBudget;
  now?: () => number;
  requestTimeoutMs?: number;
  retryDelayMs?: number;
  /** Observe completed API requests, including route packs, retries and body reads. */
  onMetric?: (metric: ApiClientMetric) => void;
}

export interface ApiClientMetric {
  route: 'catalog' | 'latest' | 'run' | 'sample' | 'samples' | 'profile' | 'route-pack' | 'launches' | 'fields';
  elapsedMs: number;
  attempts: number;
  outcome: 'success' | 'failure' | 'aborted';
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

function expiryTime(expiresAt: string): number {
  const value = Date.parse(expiresAt);
  if (!Number.isFinite(value)) throw new InvalidApiResponseError(`Invalid expiry timestamp: ${expiresAt}`);
  return value;
}

export function assertNotExpired(expiresAt: string, now = Date.now()): void {
  if (expiryTime(expiresAt) <= now) throw new ExpiredBuildError(expiresAt);
}

interface ProblemBudget { budget: PreparationBudget | undefined; priority: RequestPriority }

/** Bound even an untrusted error page. Each endpoint supplies its own fallback. */
export async function readProblem(response: Response, signal?: AbortSignal, client?: ProblemBudget) {
  try {
    const result = await readJsonBounded(response, 64 * 1024, signal, client?.budget, client?.priority);
    const body = result.value as { title?: unknown; detail?: unknown } | null;
    result.release();
    return {
      title: typeof body?.title === 'string' ? body.title : undefined,
      detail: typeof body?.detail === 'string' ? body.detail : undefined
    };
  } catch (error) {
    if (client && error instanceof ForecastCapacityError) throw error;
    return {};
  }
}

export async function readError(response: Response, signal?: AbortSignal, client?: ProblemBudget): Promise<ApiError> {
  const { title, detail } = await readProblem(response, signal, client);
  return new ApiError(response.status, title ?? `http-${response.status}`,
    detail ?? title ?? (response.statusText || `HTTP ${response.status}`),
    client ? retryDelayMs(response.headers.get('retry-after'), 0) : 0);
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new InvalidApiResponseError(`${name} must be a non-empty string`);
  return value;
}

function reserveJson(budget: PreparationBudget | undefined, category: string, bytes: number, priority: RequestPriority): PreparationLease | undefined {
  if (!budget) return undefined;
  const lease = budget.reserve(category, bytes, priority);
  if (!lease) throw new ForecastCapacityError('capacity', 'JSON preparation budget exhausted');
  return lease;
}

async function readJsonBounded(response: Response, limit = MAX_POINT_RESPONSE_BYTES, signal?: AbortSignal, budget?: PreparationBudget, priority: RequestPriority = 'foreground'): Promise<{ value: unknown; release(): void }> {
  const declaredBytes = Number(response.headers.get('content-length'));
  // Background bodies reserve without the foreground reserve; refuse before downloading one that cannot be parsed.
  const peak = declaredBytes * (1 + JSON_PARSED_ESTIMATE_PER_BYTE + JSON_UTF16_BYTES_PER_BYTE);
  if (budget && priority === 'background' && declaredBytes > 0 && declaredBytes <= limit && !budget.canReserve(peak, 'background')) {
    await response.body?.cancel().catch(() => {});
    throw new ForecastCapacityError('capacity', 'JSON preparation budget exhausted');
  }
  const body = await readBoundedBody(response, limit, signal, size => reserveJson(budget, 'json-buffer', size, priority));
  try {
    const parsedLease = reserveJson(budget, 'json-parsed', body.bytes.length * JSON_PARSED_ESTIMATE_PER_BYTE, priority);
    try {
      const textLease = reserveJson(budget, 'json-text', body.bytes.length * JSON_UTF16_BYTES_PER_BYTE, priority);
      try {
        let value: unknown;
        try { value = JSON.parse(new TextDecoder().decode(body.bytes)); }
        catch { throw new InvalidApiResponseError('Response is not valid JSON'); }
        return { value, release() { parsedLease?.release(); } };
      } finally { textLease?.release(); }
    } catch (error) { parsedLease?.release(); throw error; }
  } finally { body.release(); }
}

export function validatePoint(point: GeoPoint): void {
  if (!Number.isFinite(point.lat) || point.lat < -90 || point.lat > 90) throw new RangeError('lat out of range');
  if (!Number.isFinite(point.lon) || point.lon < -180 || point.lon > 180) throw new RangeError('lon out of range');
}

function sampleSelection(build: PinnedBuild, request: Pick<SampleRequest, 'frames' | 'layers'>, defaults = build.manifest.layers, points = 1, scalarLimit = true) {
  const frames = request.frames ?? [build.manifest.frames[0]!.id];
  const expectedFrames = frames === 'all' ? build.manifest.frames.map(frame => frame.id) : [...frames];
  const layers = request.layers ?? defaults;
  if (!expectedFrames.length || new Set(expectedFrames).size !== expectedFrames.length) throw new RangeError('frames must be non-empty and unique');
  if (!layers.length || new Set(layers).size !== layers.length) throw new RangeError('layers must be non-empty and unique');
  if (expectedFrames.some(id => !build.manifest.frames.some(frame => frame.id === id))) throw new RangeError('unknown frame');
  if (layers.some(layer => !build.manifest.layers.includes(layer))) throw new RangeError('unknown layer');
  if (scalarLimit && points * expectedFrames.length * layers.length > build.manifest.descriptors.maxSampleValues) throw new RangeError(`select at most ${build.manifest.descriptors.maxSampleValues} point/frame/layer values`);
  return { expectedFrames, layers, frameQuery: frames === 'all' ? 'all' : frames.join(',') };
}

function admit<T>(parse: () => T, message: string): T {
  try { return parse(); }
  catch (error) { throw new InvalidApiResponseError(error instanceof Error && error.message ? error.message : message); }
}

function pointPath(build: PinnedBuild, route: 'sample' | 'samples' | 'profile'): string {
  return `${runPath(build.manifest)}/${route}`;
}

function pointQuery({ lat, lon }: GeoPoint, frame: string, layers: readonly LayerId[]) {
  return new URLSearchParams({ lat: String(lat), lon: String(lon), frame, layers: layers.join(',') });
}

export class ForecastClient {
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  protected readonly now: () => number;
  private readonly requestTimeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly onMetric: ApiClientOptions['onMetric'];
  private readonly budget: PreparationBudget | undefined;
  private readonly terrainCache = new PointTerrainCache();
  private readonly catalogEntries = new Map<ModelId, CatalogModelEntry>();
  readonly rollbacks = new RollbackHistory();

  constructor(options: ApiClientOptions) {
    this.baseUrl = normalizeBaseUrl(requireString(options.baseUrl, 'baseUrl'));
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? Date.now;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.retryDelayMs = options.retryDelayMs ?? 200;
    this.onMetric = options.onMetric;
    this.budget = options.budget;
    if (!(this.requestTimeoutMs > 0) || !Number.isFinite(this.requestTimeoutMs) || this.retryDelayMs < 0 || !Number.isFinite(this.retryDelayMs)) throw new RangeError('Invalid request timing budget');
  }

  protected async getJson<T>(route: ApiClientMetric['route'], path: string, signal: AbortSignal | undefined, validate: (value: unknown, response: Response) => T, priority: RequestPriority | RequestDemand = 'foreground'): Promise<T> {
    const { result, response } = await this.get(route, path, signal, 'application/json', async (response, aborted) => ({
      result: await readJsonBounded(response, MAX_POINT_RESPONSE_BYTES, aborted, this.budget, typeof priority === 'string' ? priority : priority.priority),
      response
    }), priority);
    try { return validate(result.value, response); } finally { result.release(); }
  }

  /** GET `path` within a per-attempt deadline, retrying network, rate-limit and gateway failures once across `Retry-After`. */
  protected async get<T>(route: ApiClientMetric['route'], path: string, signal: AbortSignal | undefined, accept: string, read: (response: Response, signal: AbortSignal) => Promise<T>, demand: RequestPriority | RequestDemand): Promise<T> {
    if (signal?.aborted) throw signal.reason;
    const started = this.onMetric ? performance.now() : 0;
    let attempts = 0, outcome: ApiClientMetric['outcome'] = 'failure';
    const deadline = new AbortController();
    const aborted = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armDeadline = () => {
      clearTimeout(timer);
      timer = setTimeout(() => deadline.abort(new ApiError(408, 'deadline-exceeded', 'Request deadline exceeded')), this.requestTimeoutMs);
    };
    const retryable = (error: unknown) => error instanceof TypeError || (error instanceof ApiError && (error.status === 429 || isTransientStatus(error.status)));
    const canceled = new Promise<never>((_, reject) => aborted.addEventListener('abort', () => reject(aborted.reason), { once: true }));
    const load = () => retryAttempt(async () => {
      attempts++;
      armDeadline();
      let responseLease: PreparationLease | undefined;
      try {
        const scheduler = schedulerTransport(this.fetchImpl);
        const priority = typeof demand === 'string' ? demand : demand.priority;
        if (this.budget && scheduler?.budget !== this.budget) responseLease = reserveJson(this.budget, 'response', MAX_POINT_RESPONSE_BYTES, priority);
        const url = this.baseUrl + path;
        const init = { method: 'GET', headers: { accept }, signal: aborted, priority: priority === 'background' ? 'low' : 'high' } as RequestInit;
        let response: Response;
        if (scheduler && typeof demand !== 'string') {
          const handle = scheduler.schedule(url, init);
          demand.promote = handle.promote;
          response = await handle.response;
        } else response = await this.fetchImpl(url, init);
        if (!response.ok) throw await readError(response, aborted, { budget: this.budget, priority });
        return await read(response, aborted);
      } finally { responseLease?.release(); }
    }, { retries: 1, minTimeout: this.retryDelayMs, randomize: true, signal: aborted,
      onFailedAttempt: ({ error, retriesLeft }) => {
        if (retriesLeft <= 0 || !retryable(error)) return;
        clearTimeout(timer);
        if (error instanceof ApiError) return waitForRetry(Math.max(0, error.retryAfterMs - this.retryDelayMs), aborted);
      },
      shouldRetry: ({ error }) => retryable(error) });
    try {
      const result = await Promise.race([load(), canceled]);
      outcome = 'success';
      return result;
    } finally {
      clearTimeout(timer);
      deadline.abort(); // Releases the combined signal from a caller signal that outlives the request.
      try {
        this.onMetric?.({ route, attempts, elapsedMs: performance.now() - started,
          outcome: signal?.aborted && outcome === 'failure' ? 'aborted' : outcome });
      } catch { /* Observer failures leave the request result intact. */ }
    }
  }

  /** Discovery can displace a run that remains readable by explicit ID. */
  isWithdrawn(model: ModelId, buildId: string): boolean {
    return this.rollbacks.isWithdrawn(model, buildId);
  }

  /** Legacy device withdrawals can omit the model. */
  onWithdrawal(listener: (model: ModelId | undefined) => void): () => void {
    return this.rollbacks.onWithdrawal(listener);
  }

  async catalog(options: RequestOptions = {}): Promise<CatalogModelEntry[]> {
    return (await this.catalogResponse(options)).models;
  }

  private mergeCatalog(models: CatalogModelEntry[], fromDevice: boolean): { models: CatalogModelEntry[]; unread: boolean } {
    const now = this.now();
    let unread = false;
    const merged = models.map(entry => {
      if (fromDevice) {
        delete entry.activation;
        delete entry.rolledBackFrom;
        return entry;
      }
      if (entry.available) {
        this.rollbacks.observe(entry, now);
        const expiresAt = entry.expiresAt ?? entry.freshness?.expiresAt;
        if (expiresAt === undefined || Date.parse(expiresAt) > now) this.catalogEntries.set(entry.model, { ...entry });
        return entry;
      }
      if (entry.error === 'storage-unavailable') {
        const prior = this.catalogEntries.get(entry.model);
        const priorExpiry = prior?.expiresAt ?? prior?.freshness?.expiresAt;
        if (prior && (priorExpiry === undefined || Date.parse(priorExpiry) > now)
          && (prior.latestBuildId === undefined || !this.isWithdrawn(entry.model, prior.latestBuildId))) {
          return { ...prior };
        }
        this.catalogEntries.delete(entry.model);
        unread = true;
        return entry;
      }
      this.catalogEntries.delete(entry.model);
      return entry;
    });
    return { models: merged, unread };
  }

  /** The catalog with the Worker deployment that built it (absent from unmarked local Workers). */
  async catalogResponse(options: RequestOptions = {}): Promise<{ models: CatalogModelEntry[]; deploymentId?: string }> {
    const read = async () => {
      const { parsed, fromDevice } = await this.getJson('catalog', '/v1/catalog', options.signal,
        (value, response) => ({ parsed: admit(() => clientCatalogSchema.safeParse(projectKnownResponse(value)), 'catalog response does not match contract schema'), fromDevice: response.headers.has(DEVICE_HEADER) }), options.priority);
      if (!parsed.success) throw new InvalidApiResponseError('catalog response does not match contract schema');
      const { models, unread } = this.mergeCatalog(parsed.data.models, fromDevice);
      return { data: { ...parsed.data, models }, unread };
    };
    const first = await read();
    if (!first.unread) return first.data;
    await waitForRetry(CATALOG_STORAGE_RETRY_MS, options.signal);
    try { return (await read()).data; }
    catch (error) {
      if (options.signal?.aborted) throw error;
      return first.data;
    }
  }

  async latest(model: ModelId, options: RequestOptions & { requireLive?: boolean } = {}): Promise<PinnedBuild> {
    const { parsed, fromDevice } = await this.getJson('latest', latestManifestPath(model), options.signal,
      (value, response) => ({ parsed: clientLatestSchema.safeParse(value), fromDevice: response.headers.has(DEVICE_HEADER) }), options.priority);
    if (!parsed.success) throw new InvalidApiResponseError('latest response does not match contract schema');
    const raw = parsed.data;
    const pointer = raw.pointer;
    if (pointer.model !== model) throw new InvalidApiResponseError('pointer model does not match request');
    if (raw.manifest === undefined) throw new InvalidApiResponseError('expanded manifest is missing');
    let projected: ReturnType<typeof projectClientManifest>;
    try { projected = projectClientManifest(raw.manifest); }
    catch (error) { throw new InvalidApiResponseError(error instanceof Error ? error.message : 'latest response does not match contract schema'); }
    const manifestRaw = projected.manifest;
    if (manifestRaw.model !== model) throw new InvalidApiResponseError('manifest model does not match request');
    if (manifestRaw.buildId !== pointer.latestBuildId) throw new InvalidApiResponseError('manifest build is not the pinned pointer build');
    try { getProvenanceReference(manifestRaw); } catch { throw new InvalidApiResponseError('manifest provenance is inconsistent'); }
    const retained = pointer.retained.find(entry => entry.buildId === manifestRaw.buildId);
    if (!retained || retained.cycle !== manifestRaw.cycle || retained.expiresAt !== manifestRaw.expiresAt || retained.manifestKey !== `builds/${model}/${manifestRaw.buildId}/manifest.json`) throw new InvalidApiResponseError('manifest does not match retained entry');
    if (options.requireLive !== false) assertNotExpired(manifestRaw.expiresAt, this.now());
    if (!fromDevice) this.rollbacks.observe(pointer, this.now());
    return {
      manifest: manifestRaw,
      templates: {},
      expiresAtMs: expiryTime(manifestRaw.expiresAt),
      ...(projected.extraScalars.length ? { extraScalars: projected.extraScalars } : {}),
      publication: projected.publication,
      retained: pointer.retained,
      ...(!fromDevice && pointer.rolledBackFrom?.length ? { rolledBackFrom: pointer.rolledBackFrom, ...(pointer.activation ? { activation: pointer.activation } : {}) } : {}),
      ...(fromDevice ? { fromDevice: true } : {})
    };
  }

  /** Loads the exact retained run in a shared briefing; unavailable and expired runs stay unavailable. */
  async run(model: ModelId, buildId: string, options: RequestOptions = {}): Promise<PinnedBuild> {
    const { projected, fromDevice } = await this.getJson('run', runPath({ model, buildId: requireString(buildId, 'buildId') }), options.signal,
      (value, response) => ({ projected: admit(() => projectClientManifest(value), 'run manifest does not match contract schema'), fromDevice: response.headers.has(DEVICE_HEADER) }), options.priority);
    const manifest = projected.manifest;
    if (manifest.model !== model || manifest.buildId !== buildId) throw new InvalidApiResponseError('run manifest does not match requested model and build');
    try { getProvenanceReference(manifest); } catch { throw new InvalidApiResponseError('manifest provenance is inconsistent'); }
    assertNotExpired(manifest.expiresAt, this.now());
    return { manifest, templates: {}, expiresAtMs: expiryTime(manifest.expiresAt), publication: projected.publication,
      ...(projected.extraScalars.length ? { extraScalars: projected.extraScalars } : {}),
      ...(fromDevice ? { fromDevice: true } : {}) };
  }

  /** Terrain for an open point; always foreground, and shared loads are deduplicated across callers. */
  async pointTerrain(build: PinnedBuild, point: GeoPoint, options: Pick<RequestOptions, 'signal'> = {}): Promise<PointTerrain | null> {
    assertNotExpired(build.manifest.expiresAt, this.now());
    validatePoint(point);
    const result = await this.terrainCache.read(this.baseUrl, this.fetchImpl, build, point, {
      signal: options.signal,
      timeoutMs: this.requestTimeoutMs,
    });
    assertNotExpired(build.manifest.expiresAt, this.now());
    return result;
  }

  /** `terrain: false` skips the fine terrain read: a server answering at model ground has no use for it. */
  pointSeries(build: PinnedBuild, point: GeoPoint, { terrain = true, visibility = false }: { terrain?: boolean; visibility?: boolean } = {}): PointSeriesLoader {
    validatePoint(point);
    const location = { ...point };
    const pinned = build.manifest, { model, buildId, cycle, expiresAt } = pinned;
    const methodId = pinned.method.id, methodHash = pinned.method.hash;
    const hasCompanionFineTiles = pinned.mapData !== undefined && pinned.surfaces.some(s => s.kind === 'fine');
    return createPointSeriesLoader(build,
      (frames, layers, signal) => this.sample(build, { ...location, frames, layers, signal }),
      (frames, layers, signal) => this.profile(build, { ...location, frames, layers, signal }),
      () => {
        if (build.manifest !== pinned || pinned.model !== model || pinned.buildId !== buildId || pinned.cycle !== cycle || pinned.expiresAt !== expiresAt
          || pinned.method.id !== methodId || pinned.method.hash !== methodHash) throw new InvalidApiResponseError('Point series pinned build changed');
        assertNotExpired(expiresAt, this.now());
      },
      terrain && hasCompanionFineTiles ? signal => this.pointTerrain(build, location, { signal }) : undefined,
      visibility,
    );
  }

  async sample(build: PinnedBuild, request: SampleRequest): Promise<SamplePayload> {
    if (build.expiresAtMs <= (request.now ?? this.now())) throw new ExpiredBuildError(build.manifest.expiresAt);
    validatePoint(request);
    const { expectedFrames, layers, frameQuery } = sampleSelection(build, request);
    const params = pointQuery(request, frameQuery, layers);
    const path = `${pointPath(build, 'sample')}?${params}`;
    const parsed = await this.getJson('sample', path, request.signal, value => admit(() => sampleResponseV5Schema.safeParse(projectKnownResponse(value, build.publication)), 'sample response does not match contract schema'), request.priority);
    if (build.expiresAtMs <= this.now()) throw new ExpiredBuildError(build.manifest.expiresAt);
    if (!parsed.success) throw new InvalidApiResponseError('sample response does not match contract schema');
    const payload = parsed.data;
    validateSampleSurfaces(sampleSurfaces(build), payload);
    validateSample(build, request, expectedFrames, layers, payload);
    return payload;
  }

  async profile(build: PinnedBuild, request: SampleRequest & { terrain?: 'model' }): Promise<ProfileResponse> {
    assertNotExpired(build.manifest.expiresAt, request.now ?? this.now());
    validatePoint(request);
    const native = build.manifest.surfaces.find(surface => surface.kind === 'native');
    if (!native?.profiles) throw new RangeError('Build has no native profiles');
    const { expectedFrames, layers, frameQuery } = sampleSelection(build, request, native.layers, 1, false);
    if (layers.some(layer => !native.layers.includes(layer))) throw new RangeError('Profile layers must belong to the native surface');
    if (estimateProfileResponseBytes(expectedFrames.length, native.profiles.levelCount, layers.length) > MAX_POINT_RESPONSE_BYTES) throw new RangeError('Selected profile response exceeds byte budget');
    const params = pointQuery(request, frameQuery, layers);
    if (request.terrain) params.set('terrain', request.terrain);
    const read = () => this.getJson('profile', `${pointPath(build, 'profile')}?${params}`, request.signal, value => profileResponseSchema.safeParse(value), request.priority);
    const parsed = await read().catch(error => {
      // An older Worker rejects unknown query parameters.
      if (!request.terrain || !(error instanceof ApiError && error.status === 400 && error.code === 'invalid-query')) throw error;
      params.delete('terrain');
      return read();
    });
    assertNotExpired(build.manifest.expiresAt, this.now());
    if (!parsed.success) throw new InvalidApiResponseError('profile response does not match contract schema');
    const payload = parsed.data;
    if (payload.cycle !== build.manifest.cycle || payload.createdAt !== build.manifest.createdAt) throw new InvalidApiResponseError('profile run timestamps differ from pinned build');
    const cell = payload.cell;
    if (cell) {
      const position = gridToGeographic(native.grid, cell.index % native.grid.width, Math.floor(cell.index / native.grid.width));
      if (cell.surfaceId !== native.id || cell.index >= native.grid.width * native.grid.height || !position || Math.abs(position.lat - cell.lat) > 1e-6 || Math.abs(position.lon - cell.lon) > 1e-6) {
        throw new InvalidApiResponseError('profile cell differs from the pinned native grid');
      }
    }
    validateSample(build, request, expectedFrames, layers, payload);
    for (const frame of payload.frames) {
      if (frame.profile.levels.length > native.profiles.levelCount || (cell === null ? frame.profile.status !== 'outside-domain' || frame.profile.modelTerrainM !== null : frame.profile.status === 'outside-domain') ||
        layers.some(layer => frame.layers[layer]!.interpolated || (cell === null ? frame.layers[layer]!.status !== 'outside-domain' : frame.layers[layer]!.status === 'outside-domain'))) {
        throw new InvalidApiResponseError('profile coverage or levels differ from selected native cell');
      }
    }
    return payload;
  }
}

function sampleSurfaces(build: PinnedBuild): string {
  return JSON.stringify(build.manifest.surfaces.map(({ id, kind, layers, coverage }) => ({ id, kind, layers, coverage })));
}

function validateSampleSurfaces(expected: string, payload: SamplePayload): void {
  if (JSON.stringify(payload.surfaces) !== expected) throw new InvalidApiResponseError('sample surfaces do not match pinned build');
}

function validateSample(build: PinnedBuild, request: GeoPoint, expectedFrames: readonly string[], layers: readonly LayerId[], payload: Omit<SamplePayload, 'version' | 'surfaces'>): void {
  if (payload.model !== build.manifest.model || payload.buildId !== build.manifest.buildId) {
    throw new InvalidApiResponseError('sample does not match pinned build');
  }
  if (!sampleEchoMatches(payload, request)) {
    throw new InvalidApiResponseError('sample coordinates do not match requested point');
  }
  const method = build.publication?.method ?? build.manifest.method;
  // The pinned build's expiry is the deadline: a device holding the run moves it to its last stored hour.
  if (payload.method.id !== method.id || payload.method.hash !== method.hash) {
    throw new InvalidApiResponseError('sample method does not match pinned build');
  }
  for (const key of ['provider', 'provenanceKey', 'provenanceSha256'] as const) {
    if (payload.source[key] !== build.manifest.source[key]) throw new InvalidApiResponseError('sample source does not match pinned build');
  }
  const receivedFrames = new Set(payload.frames.map(frame => frame.id));
  if (receivedFrames.size !== payload.frames.length || receivedFrames.size !== expectedFrames.length || expectedFrames.some(id => !receivedFrames.has(id))) {
    throw new InvalidApiResponseError('sample frames do not match the requested selection');
  }
  validateFrames(build, layers, payload.frames);
}

/** The full point selection for every launch. A partial tile can serve only its exact, validated coordinates. */
export function readLaunchHours(value: unknown, build: PinnedBuild, frame: string, sites: string): LaunchHoursResponse['rows'] {
  const parsed = launchHoursResponseSchema.safeParse(value);
  const { layers, profile, sample } = pointSelection(build, true);
  if (!parsed.success || parsed.data.model !== build.manifest.model || parsed.data.buildId !== build.manifest.buildId ||
      parsed.data.frame !== frame || parsed.data.sites !== sites || !profile || !sample.frames?.has(frame) ||
      parsed.data.rows.some(({ point }) => point.id !== frame || point.profile.status === 'outside-domain' || point.profile.levels.length > profile.levelCount)) {
    throw new InvalidApiResponseError('Launch hours differ from pinned build, sites or frame');
  }
  validateFrames(build, layers, parsed.data.rows.map(({ point }) => point));
  const native = profile.layers.filter(layer => !sample.layers.includes(layer));
  for (const { point } of parsed.data.rows) {
    if (native.some(layer => point.layers[layer]!.interpolated || point.layers[layer]!.status === 'outside-domain') ||
        sample.layers.every(layer => point.layers[layer]!.status === 'outside-domain')) {
      throw new InvalidApiResponseError('Launch coverage differs from point selection');
    }
  }
  return parsed.data.rows;
}

function validateFrames(build: PinnedBuild, layers: readonly LayerId[], frames: SamplePayload['frames']): void {
  const expectedById = new Map(build.manifest.frames.map(frame => [frame.id, frame]));
  const owners = layers.map(layer => ({ layer, spec: build.manifest.descriptors.layers[layer]!,
    surfaceId: build.manifest.surfaces.find(surface => surface.layers.includes(layer))?.id }));
  for (const frame of frames) {
    const expected = expectedById.get(frame.id);
    if (!expected || frame.validTime !== expected.validTime || frame.intervalStart !== expected.intervalStart || frame.intervalEnd !== expected.intervalEnd) {
      throw new InvalidApiResponseError(`sample frame ${frame.id} times do not match pinned build`);
    }
    if (Object.keys(frame.layers).length !== layers.length || layers.some(layer => !Object.hasOwn(frame.layers, layer))) {
      throw new InvalidApiResponseError(`sample frame ${frame.id} layers do not match the requested selection`);
    }
    for (const { layer, spec, surfaceId } of owners) {
      const cell = frame.layers[layer]!;
      if (cell.surfaceId !== surfaceId) throw new InvalidApiResponseError(`sample frame ${frame.id} has an invalid ${layer} surface`);
      if (cell.support < 0 || cell.support > SUPPORT_MASK || (cell.support & ~SUPPORT_MASK) !== 0 || (!spec.supportsLiftFlags && cell.support !== 0) ||
          (cell.status === 'valid' && cell.value === null) ||
          ((cell.status === 'no-usable-lift' || cell.status === 'not-evaluated' || cell.status === 'hazard') && (!spec.supportsNoLift || cell.value !== spec.noLiftSampleValue)) ||
          (cell.status === 'not-evaluated' && !isConvergenceLayer(layer)) ||
          (cell.status === 'hazard' && layer !== 'star-rating') ||
          ((cell.status === 'unavailable' || cell.status === 'outside-domain') && cell.value !== null) ||
          (cell.status === 'outside-domain' && cell.support !== 0)) {
        throw new InvalidApiResponseError(`sample frame ${frame.id} has inconsistent ${layer} value/status/support`);
      }
    }
  }
}

/** The map also requests route packs, long field series and groups of points. */
export class ApiClient extends ForecastClient {
  async fieldSeries(build: PinnedBuild, request: SampleRequest & { layers: readonly LayerId[] }): Promise<SamplePayload> {
    const frames = sampleSelection(build, { ...request, frames: request.frames ?? 'all' }, build.manifest.layers, 1, false).expectedFrames;
    const pages = fieldSeriesPages(frames, request.layers.length, build.manifest.descriptors.maxSampleValues);
    if (!pages.length) throw new RangeError('Field series requires a frame');
    const order = new Map(frames.map((id, index) => [id, index]));
    let payload: SamplePayload | undefined;
    const collected: SamplePayload['frames'][number][] = [];
    for (const page of pages) {
      request.signal?.throwIfAborted();
      const part = await this.sample(build, { ...request, frames: page });
      payload ??= part;
      collected.push(...part.frames);
    }
    collected.sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0));
    if (!payload) throw new RangeError('Field series requires a frame');
    return { ...payload, frames: collected };
  }

  /** Route pack for block `block` of `build`'s route grid over `routePackDays`' day `day`. */
  async routePack(build: PinnedBuild, block: readonly [number, number], day: number, signal?: AbortSignal, priority: RequestPriority | RequestDemand = 'foreground'): Promise<RoutePack> {
    assertNotExpired(build.manifest.expiresAt, this.now());
    const root = runPath(build.manifest);
    const bytes = await this.get('route-pack', routePackPath(root, block, day), signal, 'application/octet-stream',
      async (response, aborted) => (await readBoundedBody(response, MAX_ROUTE_PACK_BYTES, aborted)).bytes, priority);
    const pack = admit(() => decodeRoutePack(bytes), 'route pack does not match its layout');
    if (!routePackMatches(pack, build.manifest, block, day) || pack.version !== 2) {
      throw new InvalidApiResponseError('route pack does not match pinned build or block, day or version');
    }
    assertNotExpired(build.manifest.expiresAt, this.now());
    return pack;
  }

  async samples(build: PinnedBuild, request: MultiPointSampleRequest): Promise<MultiPointSampleResponse> {
    assertNotExpired(build.manifest.expiresAt, request.now ?? this.now());
    if (!request.points.length || request.points.length > MAX_SAMPLE_POINTS) throw new RangeError(`Select 1–${MAX_SAMPLE_POINTS} points`);
    for (const point of request.points) validatePoint(point);
    const { expectedFrames, layers, frameQuery } = sampleSelection(build, request, build.manifest.layers, request.points.length);
    const params = new URLSearchParams({ points: request.points.map(point => `${point.lat},${point.lon}`).join(';'), frame: frameQuery, layers: layers.join(',') });
    const parsed = await this.getJson('samples', `${pointPath(build, 'samples')}?${params}`, request.signal, value => admit(() => multiPointSampleResponseSchema.safeParse(projectKnownResponse(value, build.publication)), 'multi-point sample response does not match contract schema'), request.priority);
    assertNotExpired(build.manifest.expiresAt, this.now());
    if (!parsed.success) throw new InvalidApiResponseError('multi-point sample response does not match contract schema');
    const payload = parsed.data;
    if (payload.model !== build.manifest.model || payload.buildId !== build.manifest.buildId || payload.points.length !== request.points.length) {
      throw new InvalidApiResponseError('multi-point sample does not match pinned build or requested points');
    }
    const surfaces = sampleSurfaces(build);
    for (const { index, sample } of payload.points) {
      validateSampleSurfaces(surfaces, sample);
      validateSample(build, request.points[index]!, expectedFrames, layers, sample);
    }
    return payload;
  }
}
