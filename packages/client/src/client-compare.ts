import { withinGeographicBounds, type GeographicBounds } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type CatalogModelEntry, type ModelId } from '@av/contracts/publication';
import { windFromComponents } from '@av/soaring';
import type { ApiClient } from './client-api.js';
import { selectAutoFrame } from './client-auto.js';
import type { GeoPoint, PinnedBuild } from './client-types.js';

/** Layers one comparison row reads, when the model publishes them. */
export const COMPARE_LAYERS = ['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v'] as const satisfies readonly LayerId[];

/** One model's values at the point; null where the model does not publish the layer or has no valid value. */
export interface ModelComparisonValues {
  readonly liftTopMslM: number | null;
  /** The lift layer says there is no usable lift here, which differs from having no data. */
  readonly noLift: boolean;
  readonly climbMps: number | null;
  readonly lclMslM: number | null;
  readonly windSpeedMps: number | null;
  readonly windDirectionDeg: number | null;
}

interface RowBase { readonly model: ModelId; readonly label: string; readonly spacingM: number | null }
export type ModelComparisonRow =
  | RowBase & { readonly state: 'loading' }
  /** The point is outside the model's domain; nothing was loaded for it. */
  | RowBase & { readonly state: 'outside' }
  /** No live build, or the build or its sample could not be read. */
  | RowBase & { readonly state: 'unavailable' }
  /** The live build has no frame covering the requested time. */
  | RowBase & { readonly state: 'no-hour'; readonly build: PinnedBuild }
  | RowBase & { readonly state: 'ready'; readonly build: PinnedBuild; readonly frame: { readonly id: string; readonly validTime: string }; readonly values: ModelComparisonValues };

export interface CompareOptions {
  readonly point: GeoPoint;
  readonly validTimeMs: number;
  readonly signal: AbortSignal;
  /** Builds already pinned by the caller, reused instead of fetched while live. */
  readonly builds?: readonly PinnedBuild[];
  /** Called each time a row changes, with every row in model order. */
  readonly onRows?: (rows: readonly ModelComparisonRow[]) => void;
  readonly now?: () => number;
}

const covers = (bounds: GeographicBounds | readonly number[] | undefined, point: GeoPoint) =>
  bounds !== undefined && withinGeographicBounds(point.lat, point.lon, bounds as GeographicBounds);

/**
 * Every published model at one point and time: the models whose domain holds the point each load
 * their live build and one sample of `COMPARE_LAYERS` at the frame covering `validTimeMs`; the
 * rest are reported as outside without any request. Rejects only when `signal` aborts.
 */
export async function compareModelsAtPoint(api: Pick<ApiClient, 'catalog' | 'latest' | 'sample'>, options: CompareOptions): Promise<ModelComparisonRow[]> {
  const { point, signal, now = Date.now } = options;
  let catalog: readonly CatalogModelEntry[] | null = null;
  try { catalog = await api.catalog({ signal }); }
  catch { signal.throwIfAborted(); }
  const rows: ModelComparisonRow[] = MODEL_OPTIONS.map(option => {
    const entry = catalog?.find(item => item.model === option.modelId);
    const base: RowBase = { model: option.modelId, label: option.label, spacingM: entry?.nominalDxMeters ?? option.nominalDxMeters ?? null };
    if (!covers(entry?.bounds ?? option.bounds, point)) return { ...base, state: 'outside' };
    const expiresAt = entry?.expiresAt ?? entry?.freshness?.expiresAt;
    if (entry && (!entry.available || (expiresAt !== undefined && !(Date.parse(expiresAt) > now())))) return { ...base, state: 'unavailable' };
    return { ...base, state: 'loading' };
  });
  const publish = () => { if (!signal.aborted) options.onRows?.(rows.slice()); };
  publish();
  await Promise.all(rows.map(async (row, index) => {
    if (row.state !== 'loading') return;
    rows[index] = await compareOne(api, row, options);
    publish();
  }));
  signal.throwIfAborted();
  return rows;
}

async function compareOne(api: Pick<ApiClient, 'latest' | 'sample'>, row: RowBase, options: CompareOptions): Promise<ModelComparisonRow> {
  const { point, validTimeMs, signal, now = Date.now } = options;
  const base: RowBase = { model: row.model, label: row.label, spacingM: row.spacingM };
  try {
    const reused = options.builds?.find(build => build.manifest.model === row.model && build.expiresAtMs > now());
    const build = reused ?? await api.latest(row.model, { signal });
    if (!withinGeographicBounds(point.lat, point.lon, build.manifest.descriptors.bounds)) return { ...base, state: 'outside' };
    const frame = selectAutoFrame(renderedFrames(build.manifest), validTimeMs);
    if (!frame) return { ...base, state: 'no-hour', build };
    const layers = COMPARE_LAYERS.filter(layer => build.manifest.layers.includes(layer));
    if (!layers.length) return { ...base, state: 'unavailable' };
    const sample = await api.sample(build, { lat: point.lat, lon: point.lon, frames: [frame.id], layers, signal });
    const values = sample.frames[0]?.layers ?? {};
    if (Object.values(values).length && Object.values(values).every(value => value.status === 'outside-domain')) return { ...base, state: 'outside' };
    const read = (layer: LayerId) => values[layer]?.status === 'valid' ? values[layer].value : null;
    const wind = windFromComponents(read('bl-mean-wind-u'), read('bl-mean-wind-v'));
    return {
      ...base, state: 'ready', build, frame: { id: frame.id, validTime: frame.validTime },
      values: {
        liftTopMslM: read('usable-lift-msl'), noLift: values['usable-lift-msl']?.status === 'no-usable-lift',
        climbMps: read('thermal-velocity'), lclMslM: read('surface-lcl-msl'),
        windSpeedMps: wind.speedMps, windDirectionDeg: wind.directionDeg
      }
    };
  } catch {
    signal.throwIfAborted();
    return { ...base, state: 'unavailable' };
  }
}

/** Largest minus smallest of the ready rows' values, or null with fewer than two values. */
export function comparisonSpread(rows: readonly ModelComparisonRow[], pick: (values: ModelComparisonValues) => number | null): number | null {
  const values = rows.flatMap(row => row.state === 'ready' ? [pick(row.values)] : []).filter((value): value is number => value !== null);
  return values.length < 2 ? null : Math.max(...values) - Math.min(...values);
}
