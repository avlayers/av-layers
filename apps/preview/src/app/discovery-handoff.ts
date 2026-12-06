import { AUTO_MODEL_ID, type PinnedBuild } from '@av/client';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import type { Services } from './services';

/**
 * The first discovery requests, started before the map bundle loads; the forecast session consumes them.
 * `latest` is the build of the model Auto showed at a restored view, fetched beside the catalog.
 * `controller` aborts both: on dispose, or when the first load is for another model.
 */
export interface DiscoveryHandoff {
  model: ModelId | 'auto';
  result: Promise<PinnedBuild | CatalogModelEntry[]>;
  latest?: { model: ModelId; result: Promise<PinnedBuild> };
  controller: AbortController;
}

/** Explicit models fetch their latest build; Auto fetches the catalog, and `autoHint`'s build beside it. A failure stays a rejection for the consumer. */
export function startDiscovery(services: Services, model: ModelId | 'auto', autoHint: ModelId | null = null): DiscoveryHandoff {
  const controller = new AbortController(), signal = controller.signal;
  const auto = model === AUTO_MODEL_ID;
  const result: Promise<PinnedBuild | CatalogModelEntry[]> = auto ? services.api.catalog({ signal }) : services.api.latest(model, { signal });
  const latest = auto && autoHint ? { model: autoHint, result: services.api.latest(autoHint, { signal }) } : undefined;
  // Unconsumed handoffs are aborted; the rejection must not surface as unhandled.
  result.catch(() => undefined); latest?.result.catch(() => undefined);
  return { model, result, ...(latest ? { latest } : {}), controller };
}
