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
