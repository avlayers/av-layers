import { frameLayoutPath, framePackPath, framePath, historyRunPath, historyRunsPath, runPath, seriesPackPath, seriesPath } from '@av/contracts/paths';
import { ApiClient, ApiError, InvalidApiResponseError, launchTilePath, readBoundedBody, readLaunchTile, type PinnedBuild } from '@av/client';
import { projectClientManifest } from '@av/contracts/manifest-client';
import type { LaunchTile } from '@av/contracts/launch-file';
import { frameLayoutSchema, type FrameLayout } from '@av/contracts/wind-data';
import { SERIES_INDEX_LIMIT, windSeriesLayoutSchema, type WindSeriesLayout } from '@av/contracts/wind-series';

/** Most API requests one tool call may make; past this the call stops. A 7-day `point` on one model makes a few, Auto adds a catalog and each covering model's latest; a past call plans its days and tiles to fit it (`pastFits`). */
export const MAX_UPSTREAM_REQUESTS = 200;
const ROUTE_PACK_UNITS = 8;
// Worst-case `/route-estimate` price at $2/M units: 768 R2 reads (`apps/api/src/xc-estimate.ts`) plus 15 s CPU (`apps/api/wrangler.json`).
const ESTIMATE_UNITS = 290;
// Fixed CPU allowance added to `x-av-r2-reads` when a `/route-estimate` answer reports its reads.
const ESTIMATE_CPU_UNITS = 4;
/** Reservation for `suggest`: normal reads plus one worst-case `/route-estimate`. */
export const SEARCH_UNITS = MAX_UPSTREAM_REQUESTS + ESTIMATE_UNITS;
/** Reservation for `route` and timed `reach`: covers up to 16 MiB of route packs (`route.ts`) at 8 units each. */
export const ROUTE_UNITS = 1000;

export class UpstreamLimitError extends Error {
  constructor() { super(`A tool call may make at most ${MAX_UPSTREAM_REQUESTS} forecast requests`); }
}

/** A binary read of exactly `bytes`; anything else is a malformed answer. */
const exactly = (bytes: number) => async (response: Response, aborted: AbortSignal) => {
  const body = (await readBoundedBody(response, bytes, aborted)).bytes;
  if (body.length !== bytes) throw new ApiError(502, 'short-pack', 'Pack is not the size asked for');
  return body;
};

/** A model's kept runs, oldest first, from the first UTC day `from`; `complete` false when the list stopped short of its window's end. */
export interface KeptRuns { readonly runs: readonly { readonly buildId: string; readonly created: string }[]; readonly from: string; /** When the oldest kept run was made, whatever the window. */ readonly first?: string; readonly complete: boolean }
/** A kept run's build: never expires, and its tiles come from the launch history. */
export type KeptBuild = PinnedBuild & { readonly kept: true };

/** The forecast API's client, with the launch file's tiles and the map's numeric fields. */
export class LaunchClient extends ApiClient {
  /** The requests this client has made, retries included, when it is metered. */
  readonly xcOptions: ConstructorParameters<typeof ApiClient>[0];

  constructor(options: ConstructorParameters<typeof ApiClient>[0], readonly meter?: Meter, private readonly assetFetch: typeof fetch = fetch) {
    super(options);
    this.xcOptions = options;
  }

  /** Only versioned airspace assets use this transport. Never forward the caller's IP to Pages. */
  airspaceSource(baseUrl: string) {
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, { ...init, redirect: 'manual' });
      if (!request.url.startsWith(baseUrl + '/')) throw new RangeError('Unexpected airspace origin');
      if (this.meter) charge(this.meter, 1);
      return this.assetFetch(request);
    };
    return { baseUrl, fetchImpl };
  }

  /** The map-data layout every frame of the run shares (`/data-layout`). */
  dataLayout(build: PinnedBuild, signal: AbortSignal): Promise<FrameLayout> {
    return this.getJson('fields', frameLayoutPath(runPath(build.manifest)), signal, value => frameLayoutSchema.parse(value));
  }

  /** The run's series copy layout, or null before the run has one (404). */
  async seriesLayout(build: PinnedBuild, signal: AbortSignal): Promise<WindSeriesLayout | null> {
    try {
      return await this.get('fields', seriesPath(runPath(build.manifest)), signal, 'application/json', async (response, aborted) =>
        windSeriesLayoutSchema.parse(JSON.parse(new TextDecoder().decode((await readBoundedBody(response, SERIES_INDEX_LIMIT, aborted)).bytes))), 'foreground');
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** The selected series windows in plane order. */
  seriesPack(build: PinnedBuild, { runs, bytes }: { runs: string; bytes: number }, signal: AbortSignal): Promise<Uint8Array> {
    return this.get('fields', seriesPackPath(runPath(build.manifest), runs, 'plane'), signal, 'application/octet-stream', exactly(bytes), 'foreground');
  }

  /** `spans` (`kind:first-last`, comma separated) of one frame, exactly `bytes` long. */
  framePack(build: PinnedBuild, frame: string, spans: readonly string[], bytes: number, signal: AbortSignal): Promise<Uint8Array> {
    return this.get('fields', framePackPath(framePath(runPath(build.manifest), frame), spans, 'encoded'), signal, 'application/octet-stream', exactly(bytes), 'foreground');
  }

  /**
   * The named launches of a z8 tile and their forecast; `none` where it holds none of the model's, `not-ready` when the run has no launch file,
   * `not-kept` when a kept run (`kept: true`, read from the launch history) was withdrawn.
   */
  async launchTile(build: PinnedBuild | KeptBuild, x: number, y: number, signal: AbortSignal): Promise<LaunchTile | 'none' | 'not-ready' | 'not-kept'> {
    const run = 'kept' in build ? historyRunPath(build.manifest) : runPath(build.manifest);
    try {
      return await this.get('launches', launchTilePath(run, x, y), signal, 'application/octet-stream', readLaunchTile, 'foreground');
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && error.code === 'no-launches') return 'none';
      if (error instanceof ApiError && error.status === 404 && error.code === 'not-kept') return 'not-kept';
      // An API from before the route, such as after a rollback, has no launch files either.
      if (error instanceof ApiError && error.status === 404 && (error.code === 'launches-not-ready' || error.code === 'not-found')) return 'not-ready';
      throw error;
    }
  }

  /**
   * A model's kept runs made in a UTC `month` (YYYY-MM), oldest first (`GET /v1/history/{model}/runs`), with `first`, when its
   * oldest kept run was made; null from an API without the route, which leaves past days unread. An API from before months
   * refuses the query: it is asked once more for what it lists, its last 30 days.
   */
  async keptRuns(model: string, signal: AbortSignal, month?: string): Promise<KeptRuns | null> {
    const list = (query: string) => this.getJson('run', `${historyRunsPath(model)}${query}`, signal, value => {
      const list = value as { from?: unknown; first?: unknown; complete?: unknown; runs?: unknown };
      if (typeof list?.from !== 'string' || typeof list.complete !== 'boolean' || !Array.isArray(list.runs) || (list.first !== undefined && !(typeof list.first === 'string' && Number.isFinite(Date.parse(list.first))))
        || !list.runs.every(run => typeof run?.buildId === 'string' && typeof run.created === 'string' && Number.isFinite(Date.parse(run.created)))) {
        throw new InvalidApiResponseError('kept runs do not match contract schema');
      }
      return list as KeptRuns;
    });
    try {
      return await list(month ? `?month=${month}` : '').catch(error => { if (month && error instanceof ApiError && error.status === 400 && error.code === 'invalid-query') return list(''); throw error; });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && error.code === 'not-found') return null;
      throw error;
    }
  }

  /** A kept run as a build its launch tiles are read with (`kept: true`); null when it is not kept or was withdrawn. Never expires. */
  async keptRun(model: string, buildId: string, signal: AbortSignal): Promise<KeptBuild | null> {
    try {
      return await this.getJson('run', historyRunPath({ model, buildId }), signal, value => {
        let projected: ReturnType<typeof projectClientManifest>;
        try { projected = projectClientManifest(value); } catch { throw new InvalidApiResponseError('kept run does not match contract schema'); }
        const { manifest } = projected;
        if (manifest.model !== model || manifest.buildId !== buildId) throw new InvalidApiResponseError('kept run does not match requested model and build');
        return { manifest, templates: {}, expiresAtMs: Infinity, kept: true as const };
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && (error.code === 'not-kept' || error.code === 'not-found')) return null;
      throw error;
    }
  }
}

/** Counts every request a tool call makes, retries included: the units the budget charges. Closed once the call is settled. */
export interface Meter { units: number; closed: boolean; attempts?: number; held?: number }

function charge(meter: Meter, cost: number) {
  const attempts = meter.attempts ?? meter.units;
  if (meter.closed || attempts >= MAX_UPSTREAM_REQUESTS || meter.units + cost > (meter.held ?? MAX_UPSTREAM_REQUESTS)) throw new UpstreamLimitError();
  meter.attempts = attempts + 1;
  meter.units += cost;
}

function r2Reads(response: Response): number | null {
  const raw = response.headers.get('x-av-r2-reads');
  return raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
}

/** Charge live and frozen API reads before starting the fetch, settling task searches by `x-av-r2-reads`. */
export function meteredForecast(meter: Meter, send: (request: Request) => Promise<Response>): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init), path = new URL(request.url).pathname;
    const estimate = path.endsWith('/route-estimate');
    charge(meter, estimate ? ESTIMATE_UNITS : path.endsWith('/route-pack') ? ROUTE_PACK_UNITS : 1);
    const response = await send(request);
    if (estimate && !meter.closed) {
      const reads = r2Reads(response);
      if (reads !== null) meter.units -= ESTIMATE_UNITS - Math.min(ESTIMATE_UNITS, ESTIMATE_CPU_UNITS + reads);
    }
    return response;
  };
}

/** The service binding failed before the API answered: a `TypeError`, so the client retries it as a network failure. */
export class UpstreamUnreachableError extends TypeError {}

/**
 * An API client that reaches the forecast API over the service binding, as the caller. The API rate-limits by
 * `CF-Connecting-IP`; Cloudflare sets that header on internet requests, so only this Worker can set it, and it passes the
 * caller's address on, which keeps the API's per-address limits in force for assistant traffic.
 */
export function upstreamClient(api: Fetcher, callerIp: string, meter: Meter, origin = 'https://api.internal'): LaunchClient {
  const fetchImpl = meteredForecast(meter, request => {
    request.headers.set('cf-connecting-ip', callerIp);
    return api.fetch(request).catch((error: unknown) => {
      if ((error as Error)?.name === 'AbortError') throw error;
      // p-retry retries a TypeError only with a known network message.
      throw new UpstreamUnreachableError('Network connection lost', { cause: error });
    });
  });
  // The binding ignores the host; the API's public origin keeps its cache keys shared with the app's reads.
  return new LaunchClient({ baseUrl: origin, fetchImpl }, meter);
}
