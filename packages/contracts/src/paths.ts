/** Forecast API paths. Offline lookups use the same strings as network reads. */
interface Run { readonly model: string; readonly buildId: string }

/** Production API origins: the custom domain and the workers.dev host retained for installed apps and saved areas. */
export const PRODUCTION_API_ORIGINS: readonly string[] = [
  'https://api.windmark.app',
  'https://windy-av-api-production.jdorrance.workers.dev'
];

/** Candidate cache URLs for `input`, adding the other production API origin when `input` names one. */
export function apiOriginAliases(input: string | URL): readonly string[] {
  const url = typeof input === 'string' ? new URL(input) : input;
  const href = url.href;
  const other = PRODUCTION_API_ORIGINS.find(origin => origin !== url.origin);
  return other && PRODUCTION_API_ORIGINS.includes(url.origin)
    ? [href, other + href.slice(url.origin.length)]
    : [href];
}

const modelPath = (model: string) => `/v1/models/${encodeURIComponent(model)}`;
export const latestPath = (model: string) => `${modelPath(model)}/latest`;
export const latestManifestPath = (model: string) => `${latestPath(model)}?expand=manifest`;
export const runSuffix = (buildId: string) => `/runs/${encodeURIComponent(buildId)}`;
export const runPath = ({ model, buildId }: Run) => modelPath(model) + runSuffix(buildId);
export const runRoot = (baseUrl: string, { manifest }: { readonly manifest: Run }) => baseUrl.replace(/\/+$/, '') + runPath(manifest);
export const historyRunsPath = (model: string) => `/v1/history/${encodeURIComponent(model)}/runs`;
export const historyRunPath = ({ model, buildId }: Run) => `${historyRunsPath(model)}/${encodeURIComponent(buildId)}`;

/** The descriptor and root of all numeric data for one frame. */
export const framePath = (run: string, frame: string) => `${run}/data/${encodeURIComponent(frame)}`;

export const frameLayoutPath = (run: string) => `${run}/data-layout`;
const chunkRange = (first: number, last = first, singleton: 'short' | 'range' = 'short') =>
  first === last && singleton === 'short' ? String(first) : `${first}-${last}`;
export const frameChunkPath = (frame: string, kind: string, first: number, last?: number) => `${frame}/${kind}/${chunkRange(first, last)}`;
export const frameSpan = (kind: string, first: number, last: number, singleton?: 'range') => `${kind}:${chunkRange(first, last, singleton)}`;
export function framePackPath(frame: string, spans: readonly string[], encoding: 'raw' | 'encoded' = 'raw'): string {
  const value = spans.join(',');
  return `${frame}/pack?${encoding === 'raw' ? `spans=${value}` : new URLSearchParams({ spans: value })}`;
}

export const seriesPath = (run: string) => `${run}/series`;
export const seriesRun = ({ kind, window, first, last }: { kind: string; window: number; first: number; last: number }) =>
  `${kind}:${window}:${chunkRange(first, last)}`;
export const seriesPackPath = (run: string, runs: string, order: 'frame' | 'plane') =>
  `${seriesPath(run)}/pack?${order === 'plane' ? new URLSearchParams({ runs, order }) : `runs=${runs}`}`;

/** Single-block route pack path (literal comma in `block`), version 2 by default or unversioned legacy v1. */
export const routePackPath = (run: string, block: string | readonly [number, number], day: number, version: 1 | 2 = 2) =>
  `${run}/route-pack?block=${typeof block === 'string' ? block : `${block[0]},${block[1]}`}&day=${day}${version === 2 ? '&version=2' : ''}`;

/**
 * Supported unversioned legacy cache keys for a single-block `version=2` route-pack URL:
 * literal-comma storage key first, then the `URLSearchParams`-escaped `%2C` form when distinct.
 * Returns empty for non-`/route-pack` URLs or any version other than a single `version=2`.
 */
export function legacyRoutePackUrls(input: string | URL): readonly string[] {
  const url = typeof input === 'string' ? new URL(input) : input;
  const versions = url.searchParams.getAll('version');
  if (!url.pathname.endsWith('/route-pack') || versions.length !== 1 || versions[0] !== '2') return [];
  const params = new URLSearchParams(url.searchParams);
  params.delete('version');
  const base = `${url.origin}${url.pathname}`, escaped = params.toString(), hash = url.hash;
  if (!escaped) return [`${base}${hash}`];
  const literal = escaped.replaceAll('%2C', ',');
  return literal === escaped ? [`${base}?${escaped}${hash}`] : [`${base}?${literal}${hash}`, `${base}?${escaped}${hash}`];
}
