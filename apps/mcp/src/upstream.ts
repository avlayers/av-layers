import { ApiClient, ApiError, InvalidApiResponseError, readBoundedBody, type PinnedBuild } from '@av/client';
import { projectClientManifest } from '@av/contracts/manifest-client';
import { decodeLaunchTile, LAUNCH_TILE_BYTES, LAUNCH_ZOOM, type LaunchTile } from '@av/contracts/launch-file';
import { frameLayoutSchema, type FrameLayout } from '@av/contracts/wind-data';
import { SERIES_INDEX_LIMIT, windSeriesLayoutSchema, type WindSeriesLayout } from '@av/contracts/wind-series';

/** Most API requests one tool call may make; past this the call stops. A 7-day `point` on one model makes a few, Auto adds a catalog and each covering model's latest; `find` keeps its own tile budget under it. */
export const MAX_UPSTREAM_REQUESTS = 200;

export class UpstreamLimitError extends Error {
  constructor(limit = MAX_UPSTREAM_REQUESTS) { super(`A tool call may make at most ${limit} forecast requests`); }
}

const runPath = ({ manifest: { model, buildId } }: PinnedBuild) => `/v1/models/${model}/runs/${encodeURIComponent(buildId)}`;
/** A binary read of exactly `bytes`; anything else is a malformed answer. */
const exactly = (bytes: number) => async (response: Response, aborted: AbortSignal) => {
  const body = (await readBoundedBody(response, bytes, aborted)).bytes;
  if (body.length !== bytes) throw new ApiError(502, 'short-pack', 'Pack is not the size asked for');
  return body;
};

/** A model's kept runs, oldest first, from the first UTC day `from`; `complete` false when the list stopped short of the newest. */
export interface KeptRuns { readonly runs: readonly { readonly buildId: string; readonly created: string }[]; readonly from: string; readonly complete: boolean }
/** A kept run's build: never expires, and its tiles come from the launch history. */
export type KeptBuild = PinnedBuild & { readonly kept: true };

/** The forecast API's client, with the launch file's tiles and the map's numeric fields. */
export class LaunchClient extends ApiClient {
  /** The requests this client has made, retries included, when it is metered. */
  constructor(options: ConstructorParameters<typeof ApiClient>[0], readonly meter?: Meter) { super(options); }

  /** The map-data layout every frame of the run shares (`/data-layout`). */
  dataLayout(build: PinnedBuild, signal: AbortSignal): Promise<FrameLayout> {
    return this.getJson('fields', `${runPath(build)}/data-layout`, signal, value => frameLayoutSchema.parse(value));
  }

  /** The run's series copy layout, or null before the run has one (404). */
  async seriesLayout(build: PinnedBuild, signal: AbortSignal): Promise<WindSeriesLayout | null> {
    try {
      return await this.get('fields', `${runPath(build)}/series`, signal, 'application/json', async (response, aborted) =>
        windSeriesLayoutSchema.parse(JSON.parse(new TextDecoder().decode((await readBoundedBody(response, SERIES_INDEX_LIMIT, aborted)).bytes))), 'foreground');
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** `runs` (`kind:window:first-last`, comma separated) of the series copy, plane order, exactly `bytes` long. */
  seriesPack(build: PinnedBuild, runs: string, bytes: number, signal: AbortSignal): Promise<Uint8Array> {
    const query = new URLSearchParams({ runs, order: 'plane' });
    return this.get('fields', `${runPath(build)}/series/pack?${query}`, signal, 'application/octet-stream', exactly(bytes), 'foreground');
  }

  /** `spans` (`kind:first-last`, comma separated) of one frame, exactly `bytes` long. */
  framePack(build: PinnedBuild, frame: string, spans: string, bytes: number, signal: AbortSignal): Promise<Uint8Array> {
    return this.get('fields', `${runPath(build)}/data/${encodeURIComponent(frame)}/pack?${new URLSearchParams({ spans })}`, signal, 'application/octet-stream', exactly(bytes), 'foreground');
  }

  /**
   * The named launches of a z8 tile and their forecast; `none` where it holds none of the model's, `not-ready` when the run has no launch file,
   * `not-kept` when a kept run (`kept: true`, read from the launch history) was withdrawn.
   */
  async launchTile(build: PinnedBuild | KeptBuild, x: number, y: number, signal: AbortSignal): Promise<LaunchTile | 'none' | 'not-ready' | 'not-kept'> {
    const { model, buildId } = build.manifest, kept = 'kept' in build;
    try {
      return await this.get('launches', `/v1/${kept ? 'history' : 'models'}/${model}/runs/${encodeURIComponent(buildId)}/launches/${LAUNCH_ZOOM}/${x}/${y}`, signal, 'application/octet-stream',
        async (response, aborted) => decodeLaunchTile((await readBoundedBody(response, LAUNCH_TILE_BYTES, aborted)).bytes), 'foreground');
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && error.code === 'no-launches') return 'none';
      if (error instanceof ApiError && error.status === 404 && error.code === 'not-kept') return 'not-kept';
      // An API from before the route, such as after a rollback, has no launch files either.
      if (error instanceof ApiError && error.status === 404 && (error.code === 'launches-not-ready' || error.code === 'not-found')) return 'not-ready';
      throw error;
    }
  }

  /** A model's kept runs of the last 30 UTC days, oldest first (`GET /v1/history/{model}/runs`); null from an API without the route, which leaves past days unread. */
  async keptRuns(model: string, signal: AbortSignal): Promise<KeptRuns | null> {
    try {
      return await this.getJson('run', `/v1/history/${encodeURIComponent(model)}/runs`, signal, value => {
        const list = value as { from?: unknown; complete?: unknown; runs?: unknown };
        if (typeof list?.from !== 'string' || typeof list.complete !== 'boolean' || !Array.isArray(list.runs)
          || !list.runs.every(run => typeof run?.buildId === 'string' && typeof run.created === 'string' && Number.isFinite(Date.parse(run.created)))) {
          throw new InvalidApiResponseError('kept runs do not match contract schema');
        }
        return list as KeptRuns;
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && error.code === 'not-found') return null;
      throw error;
    }
  }

  /** A kept run as a build its launch tiles are read with (`kept: true`); null when it is not kept or was withdrawn. Never expires. */
  async keptRun(model: string, buildId: string, signal: AbortSignal): Promise<KeptBuild | null> {
    try {
      return await this.getJson('run', `/v1/history/${encodeURIComponent(model)}/runs/${encodeURIComponent(buildId)}`, signal, value => {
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

/** Counts every request a tool call makes, retries included: the units the budget charges, at most `limit`. Closed once the call is settled. */
export interface Meter { units: number; closed: boolean; readonly limit: number }

/** The service binding failed before the API answered: a `TypeError`, so the client retries it as a network failure. */
export class UpstreamUnreachableError extends TypeError {}

/**
 * An API client that reaches the forecast API over the service binding, as the caller. The API rate-limits by
 * `CF-Connecting-IP`; Cloudflare sets that header on internet requests, so only this Worker can set it, and it passes the
 * caller's address on, which keeps the API's per-address limits in force for assistant traffic.
 */
export function upstreamClient(api: Fetcher, callerIp: string, meter: Meter, origin = 'https://api.internal'): LaunchClient {
  const fetchImpl: typeof fetch = (input, init) => {
    if (meter.closed || meter.units >= meter.limit) return Promise.reject(new UpstreamLimitError(meter.limit));
    meter.units++;
    const request = new Request(input, init);
    request.headers.set('cf-connecting-ip', callerIp);
    return api.fetch(request).catch((error: unknown) => {
      if ((error as Error)?.name === 'AbortError') throw error;
      // p-retry retries a TypeError only with a known network message.
      throw new UpstreamUnreachableError('Network connection lost', { cause: error });
    });
  };
  // The binding ignores the host; the API's public origin keeps its cache keys shared with the app's reads.
  return new LaunchClient({ baseUrl: origin, fetchImpl }, meter);
}
