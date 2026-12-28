/** Forecast API paths. Offline lookups use the same strings as network reads. */
interface Run { readonly model: string; readonly buildId: string }

const modelPath = (model: string) => `/v1/models/${encodeURIComponent(model)}`;
export const latestPath = (model: string) => `${modelPath(model)}/latest`;
export const latestManifestPath = (model: string) => `${latestPath(model)}?expand=manifest`;
export const runSuffix = (buildId: string) => `/runs/${encodeURIComponent(buildId)}`;
export const runPath = ({ model, buildId }: Run) => modelPath(model) + runSuffix(buildId);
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
