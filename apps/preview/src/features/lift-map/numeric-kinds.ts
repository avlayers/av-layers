import type { FieldMapSource, FieldMosaic, FieldViewRequest, LiftLayer, LiftMapSource, LiftMosaic, MosaicBox, PinnedBuild } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { LAYERS, type LayerId } from '@av/contracts/layers';
import { canHideSink, isLiftLayer, scalarLayer, scalarScale } from '../../layers/registry';
import { sampleStops } from '../../themes/palette';
import type { MapTheme } from '../../themes/registry';
import { cloudPlanesOf } from './cloud-base-prep';
import { liftPicture, liftRamp, sampledRamp, type NumericPicture } from './lift-colour';

/**
 * One family of layers the numeric map draws, and everything layer-specific about it: which
 * mosaics to load, the grid they sit on and how one layer of a mosaic colours. Layers of one
 * `group` share mosaics (lift's MSL and AGL); a group switch loads again.
 */
export interface NumericMapKind {
  draws(layer: LayerId): boolean;
  group(layer: LayerId): string;
  readonly source: Pick<FieldMapSource, 'warm' | 'unsupported' | 'dispose'> & { load(request: FieldViewRequest): Promise<MosaicBox | 'unavailable'> };
  grid(build: PinnedBuild): Grid | null;
  /** `mosaic` is one this kind's source loaded, on `grid` (this kind's grid of its build); `ascentOnly` hides sink of up/down layers. */
  picture(mosaic: MosaicBox, layer: LayerId, grid: Grid | null, theme: MapTheme, ascentOnly?: boolean): NumericPicture;
  /** The 1024-entry RGBA ramp `picture` positions index; the same array for the same layer and theme. */
  ramp(layer: LayerId, theme: MapTheme): Uint8Array;
}

const surfaceGrid = (build: PinnedBuild, kind: 'fine' | 'native'): Grid | null => build.manifest.surfaces.find(surface => surface.kind === kind)?.grid ?? null;
const CLEAR = [0, 0, 0, 0] as const;

/** Lift layers from lift mosaics on the fine grid; one mosaic carries both MSL and AGL. */
export function liftKind(source: LiftMapSource): NumericMapKind {
  return {
    draws: isLiftLayer, group: () => 'lift', source, grid: build => surfaceGrid(build, 'fine'),
    picture: (mosaic, layer, _grid, theme) => liftPicture(mosaic as LiftMosaic, layer as LiftLayer, theme),
    ramp: (_layer, theme) => liftRamp(theme)
  };
}

/** Layers with a scalar record, each from its own field mosaics on the native grid. */
export function fieldKind(source: FieldMapSource): NumericMapKind {
  const ramps = new Map<string, Uint8Array>();
  return {
    draws: layer => !!scalarLayer(layer), group: layer => layer, source, grid: build => surfaceGrid(build, 'native'),
    picture(box, layer, grid, theme, ascentOnly = false) {
      const mosaic = box as FieldMosaic, record = scalarLayer(layer)!, field = record.field ?? (value => value), spec = LAYERS[layer];
      const units = mosaic.scale * scalarScale(layer, grid), low = field(record.range[0]), high = field(record.range[1]);
      const cloud = record.cloudTiers ? cloudPlanesOf(mosaic) : undefined;
      return {
        values: mosaic.values, flags: mosaic.flags, width: mosaic.width, height: mosaic.height,
        offset: mosaic.offset, scale: mosaic.scale, rampLow: low * units, rampSpan: (high - low) * units,
        zeroNoLift: spec.zeroOnNoLiftInterpolation || !!record.veil,
        hideNonPositive: spec.hideNonPositiveValues || (canHideSink(layer) && (ascentOnly || mosaic.stride > 1)), noLift: record.veil?.[theme] ?? CLEAR, hazardShare: !!record.hazardShare,
        nearestStatus: !!record.veil && mosaic.stride === 1,
        ...cloud ? { cloud, rampLow: low, rampSpan: high - low } : {}
      };
    },
    ramp(layer, theme) {
      const key = `${layer}|${theme}`, cached = ramps.get(key);
      if (cached) return cached;
      const { range: [low, high], stops } = scalarLayer(layer)!, ramp = sampledRamp(low, high, (value, out, offset) => sampleStops(stops[theme], value, out, offset));
      ramps.set(key, ramp);
      return ramp;
    }
  };
}
