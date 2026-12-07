import type { LayerId } from '@av/contracts/layers';
import { renderedLayers } from '@av/contracts/layers';
import type { PinnedBuild } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import type { ModelId } from '@av/contracts/publication';
import type { AltitudeReference } from '../../layers/registry';
import { frameIndexFor } from '../timeline/timeline-model';
import { isLiftLayer, layerRecord, liftLayerFor, scalarLayer } from '../../layers/registry';

export const LIFT_LAYERS: readonly LayerId[] = [liftLayerFor('agl'), liftLayerFor('msl')];

export interface LayerOption { readonly id: 'lift' | LayerId; readonly label: string }

export const visibleCustomLayer = (layer: LayerId | null): LayerId | null =>
  layer && !layerRecord(layer).hidden ? layer : null;

export const restoredCustomLayer = (build: PinnedBuild | null, requested: LayerId | null, changingModel: boolean): LayerId | null =>
  changingModel ? requested : validatedCustomLayer(build, requested);

export const resumeModelFor = (pending: ModelId | null, requested: ModelId): ModelId | null =>
  pending ?? (requested === 'auto' ? requested : null);

/** `requested` where `build` can draw it; a build from before the all-motion layer shows Convergence without it. */
export const validatedCustomLayer = (build: PinnedBuild | null, requested: LayerId | null): LayerId | null =>
  !requested || !build || drawable(build, requested) ? requested : requested === 'bl-w' && drawable(build, 'bl-convergence') ? 'bl-convergence' : null;

const fieldless = new Set<string>();
/**
 * Records that a build's map-data has no scalar fields (published before them), so its field
 * layers stop being offered. True the first time for a build.
 */
export function markFieldless(buildId: string): boolean {
  if (fieldless.has(buildId)) return false;
  fieldless.add(buildId);
  return true;
}

let numericDevice = true;
/** Records that this device's GPU cannot draw map-data, so layers with no raster tiles stop being offered. */
export function markNumericUnavailable(): void { numericDevice = false; }

/** Whether the map can draw `layer` of `build`: from raster tiles, or from its scalar field in map-data. */
export const drawable = (build: PinnedBuild, layer: LayerId): boolean =>
  !!build.templates[layer] || (numericDevice && !!scalarLayer(layer) && !!build.manifest.mapData && build.manifest.layers.includes(layer) && !fieldless.has(build.manifest.buildId));

/** Whether forecast controls wait: no build, an expired run, a failed map or a model loading. */
export const controlsDisabled = (forecast: { readonly build: PinnedBuild | null; readonly expired: boolean; readonly mapFailed: boolean; readonly pendingModel: string | null }): boolean =>
  !forecast.build || forecast.expired || forecast.mapFailed || forecast.pendingModel !== null;

export const shortLayerName = (layer: LayerId, descriptor?: { label: string }): string =>
  layerRecord(layer).shortName ?? (descriptor?.label ?? layer).replace(/\s*\(.*\)$/, '');

const liftLayers = (build: PinnedBuild): LayerId[] => LIFT_LAYERS.filter(layer => build.templates[layer]);

const nonLiftLayers = (build: PinnedBuild): LayerId[] => {
  const rendered = new Set(renderedLayers(build.manifest.layers, build.manifest.descriptors.layers));
  return build.manifest.layers.filter(layer => (rendered.has(layer) || scalarLayer(layer)) && drawable(build, layer) && !isLiftLayer(layer) && !layerRecord(layer).hidden);
};

export function layerOptions(build: PinnedBuild | null): readonly LayerOption[] {
  if (!build) return [];
  return [
    ...(liftLayers(build).length ? [{ id: 'lift' as const, label: 'Lift' }] : []),
    ...nonLiftLayers(build).map(id => ({ id, label: shortLayerName(id, build.manifest.descriptors.layers[id]) }))
  ];
}

export function activeLayer(build: PinnedBuild | null, reference: AltitudeReference, customLayer: LayerId | null): LayerId | null {
  if (!build) return null;
  if (customLayer && drawable(build, customLayer)) return customLayer;
  const preferred = liftLayerFor(reference);
  return build.templates[preferred] ? preferred : liftLayers(build)[0] ?? nonLiftLayers(build)[0] ?? null;
}

/**
 * The requested instant to keep once the frame at `shown` commits: a later instant the build has no frame at
 * survives, so a model switch and back returns to it; a past one gives way to the frame shown.
 */
export const keptRequest = (requested: string | null, shown: string, now: number): string =>
  requested !== null && Date.parse(requested) > now ? requested : shown;

export function committedFrame(build: PinnedBuild, requestedTime: string | null, now: number): { id: string | null; validTime: string | null } {
  const frames = renderedFrames(build.manifest), frame = frames[frameIndexFor(frames, requestedTime, now)];
  return { id: frame?.id ?? null, validTime: frame?.validTime ?? null };
}
