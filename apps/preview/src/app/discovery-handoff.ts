import { AUTO_MODEL_ID, type PinnedBuild } from '@av/client';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import type { Services } from './services';

/** The first forecast discovery request, started before the map bundle loads; the forecast session consumes it once. */
export interface DiscoveryHandoff { model: ModelId | 'auto'; result: Promise<PinnedBuild | CatalogModelEntry[]>; controller: AbortController }

/** Explicit models fetch their latest build; Auto fetches the catalog. A failure stays a rejection for the consumer. */
export function startDiscovery(services: Services, model: ModelId | 'auto'): DiscoveryHandoff {
  const controller = new AbortController(), signal = controller.signal;
  const result: Promise<PinnedBuild | CatalogModelEntry[]> = model === AUTO_MODEL_ID ? services.api.catalog({ signal }) : services.api.latest(model, { signal });
  // Unconsumed handoffs are aborted; the rejection must not surface as unhandled.
  result.catch(() => undefined);
  return { model, result, controller };
}
