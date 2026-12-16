import { AUTO_MODEL_ID, likelyAutoModel, prefetchWindFrame, type PinnedBuild } from '@av/client';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import { committedFrame } from '../features/timeline/timeline-model';
import { constrainedNetwork } from '../platform/connection';
import type { Services } from './services';

/**
 * The first discovery requests, started before the map bundle loads; the forecast session consumes them.
 * `latest` is the build of the model Auto showed at a restored view, or would try first at a first visit's area, fetched
 * beside the catalog.
 */
export interface DiscoveryHandoff {
  model: ModelId | 'auto';
  result: Promise<PinnedBuild | CatalogModelEntry[]>;
  run?: string;
  latest?: { model: ModelId; result: Promise<PinnedBuild> };
  controller: AbortController;
}

/**
 * Explicit models fetch their linked run or latest build, then the descriptor of the hour it opens on (`time`, the link's
 * `t`) for the map to join, except under Save-Data or 2G. Auto fetches the catalog and `autoHint`'s build beside it.
 */
export function startDiscovery(services: Services, model: ModelId | 'auto', autoHint: ModelId | null = null, run: string | null = null, time: string | null = null): DiscoveryHandoff {
  const controller = new AbortController(), signal = controller.signal;
  const auto = model === AUTO_MODEL_ID;
  const result: Promise<PinnedBuild | CatalogModelEntry[]> = auto ? services.api.catalog({ signal }) : run ? services.api.run(model, run, { signal }) : services.api.latest(model, { signal });
  const latest = auto && autoHint ? { model: autoHint, result: services.api.latest(autoHint, { signal }) } : undefined;
  // Unconsumed handoffs are aborted; the rejection must not surface as unhandled.
  result.catch(() => undefined); latest?.result.catch(() => undefined);
  if (!auto && !constrainedNetwork()) void (result as Promise<PinnedBuild>).then(build => {
    const frame = committedFrame(build, time, Date.now()).id;
    if (frame) return prefetchWindFrame(services.mapSource, build, frame, signal);
  }, () => undefined);
  return { model, result, ...(!auto && run ? { run } : {}), ...(latest ? { latest } : {}), controller };
}

/** A first visit under Auto: hands on the build of the model Auto tries first at its area. */
export function handFirstVisitBuild(services: Services, handoff: DiscoveryHandoff, lat: number, lon: number): void {
  const model = handoff.model === AUTO_MODEL_ID && !handoff.latest ? likelyAutoModel(lat, lon) : null;
  if (!model) return;
  handoff.latest = { model, result: services.api.latest(model, { signal: handoff.controller.signal }) };
  handoff.latest.result.catch(() => undefined);
}
