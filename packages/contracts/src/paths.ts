/** Forecast API paths. Offline lookups use the same strings as network reads. */
interface Run { readonly model: string; readonly buildId: string }

const modelPath = (model: string) => `/v1/models/${encodeURIComponent(model)}`;
export const latestPath = (model: string) => `${modelPath(model)}/latest`;
export const latestManifestPath = (model: string) => `${latestPath(model)}?expand=manifest`;
export const runPath = ({ model, buildId }: Run) => `${modelPath(model)}/runs/${encodeURIComponent(buildId)}`;
export const historyRunsPath = (model: string) => `/v1/history/${encodeURIComponent(model)}/runs`;
export const historyRunPath = ({ model, buildId }: Run) => `${historyRunsPath(model)}/${encodeURIComponent(buildId)}`;

/** The descriptor and root of all numeric data for one frame. */
export const framePath = (run: string, frame: string) => `${run}/data/${encodeURIComponent(frame)}`;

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
