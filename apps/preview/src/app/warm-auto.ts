import { isGlobeView, normalizePoint, rankCatalogModels } from '@av/client';
import { locateSampleCell } from '@av/contracts/geometry';
import { queryCamera } from '../features/navigation/query-model';
import { firstVisitTime } from '../features/timeline/arrival-hour';
import { constrainedNetwork } from '../platform/connection';
import type { FirstVisitArea } from './first-visit';
import type { DiscoveryHandoff } from './discovery-handoff';
import type { Services } from './services';

/** Start center metadata before the map loads. The session ranks the full viewport and checks coverage. */
export async function warmAuto(services: Services, handoff: DiscoveryHandoff, params: URLSearchParams, area: Promise<FirstVisitArea | null> | null, started: () => boolean): Promise<void> {
  const camera = queryCamera(params);
  if (!area && (!camera || isGlobeView(camera))) return;
  const [models, first] = await Promise.all([handoff.result, area]);
  const signal = handoff.controller.signal;
  if (started() || signal.aborted || handoff.latest || !handoff.prepare) return;
  const center = first ?? (camera && normalizePoint(camera.center[1], camera.center[0]));
  if (!center || !Array.isArray(models)) return;
  const time = params.get('t') ?? (first && firstVisitTime(first.lat, first.lon, first.zone, Date.now()));
  const validTimeMs = Date.parse(time ?? '');
  const candidates = rankCatalogModels({ models, ...center, ...(Number.isFinite(validTimeMs) ? { validTimeMs } : {}) });
  // A catalog rectangle can include a point outside every grid. In that case start one more model, serially.
  handoff.latest = new Map();
  for (const candidate of candidates) {
    if (candidate.futureOnly) continue;
    if (started() || signal.aborted || constrainedNetwork()) return;
    const model = candidate.model.model;
    const result = services.api.latest(model, { signal });
    handoff.latest.set(model, result);
    const build = await result;
    if (handoff.latest.size === 2 || build.fromDevice || build.manifest.surfaces.some(surface => locateSampleCell(surface.grid, center.lat, center.lon))) return;
  }
}
