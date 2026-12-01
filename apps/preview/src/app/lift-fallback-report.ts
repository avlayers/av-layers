import { layerMaxZoom, layerRasterMaxZoom, type PinnedBuild } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { FallbackScope } from './lift-router';

/** The counter URL for one numeric-to-raster fallback; `raster` says whether the build kept only the coarse pyramid. */
export function liftFallbackUrl(apiBaseUrl: string, build: PinnedBuild, layer: LayerId, scope: FallbackScope): string {
  const coarse = layerRasterMaxZoom(build.manifest, layer) < layerMaxZoom(build.manifest, layer);
  const params = new URLSearchParams({ model: build.manifest.model, layer, scope, raster: coarse ? 'coarse' : 'full' });
  return `${apiBaseUrl.replace(/\/+$/, '')}/v1/events/lift-fallback?${params}`;
}

/** Fire-and-forget report; a failed or blocked request is ignored. */
export function reportLiftFallback(apiBaseUrl: string, build: PinnedBuild, layer: LayerId, scope: FallbackScope, fetchImpl: typeof fetch = globalThis.fetch): void {
  try {
    void fetchImpl?.(liftFallbackUrl(apiBaseUrl, build, layer, scope), { keepalive: true, credentials: 'omit', cache: 'no-store' })?.catch(() => undefined);
  } catch { /* reporting is best effort */ }
}
