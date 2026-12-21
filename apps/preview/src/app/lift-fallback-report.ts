import type { PinnedBuild } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { FallbackScope } from './lift-router';

/** Installed clients share the counter's raster parameter. */
function liftFallbackUrl(apiBaseUrl: string, build: PinnedBuild, layer: LayerId, scope: FallbackScope): string {
  const params = new URLSearchParams({ model: build.manifest.model, layer, scope, raster: 'full' });
  return `${apiBaseUrl.replace(/\/+$/, '')}/v1/events/lift-fallback?${params}`;
}

/** Fire-and-forget report; a failed or blocked request is ignored. */
export function reportLiftFallback(apiBaseUrl: string, build: PinnedBuild, layer: LayerId, scope: FallbackScope, fetchImpl: typeof fetch = globalThis.fetch): void {
  try {
    void fetchImpl?.(liftFallbackUrl(apiBaseUrl, build, layer, scope), { keepalive: true, credentials: 'omit', cache: 'no-store' })?.catch(() => undefined);
  } catch { /* reporting is best effort */ }
}
