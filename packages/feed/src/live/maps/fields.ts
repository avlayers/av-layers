/** The fields for the colours of the map. */
import type { FieldMosaic, PinnedBuild } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import {
  CLOUD_CUMULUS,
  CLOUD_TIER_MASK,
  CLOUD_TIER_SHIFT,
  PRECIP_STORM_MASK,
  PRECIP_STORM_SHIFT
} from '@av/contracts/wind-data';
import { latLon, type Box } from '@av/pilot';
import type { Choice, Field, FieldId } from '../../feed.ts';
import { blank, unserved, type Reading } from '../../reading.ts';
import { capeFactor, climbOf } from '../air.ts';
import { fineGrid, nativeGrid } from '../cells.ts';
import type { MapSource, MapView } from './source.ts';
import { bits, converted, isEmptyIn, liftTops, numbers, type Reader } from './tiles.ts';

/** The served layer of a field, and the conversion of its values. */
interface Recipe {
  readonly layer: LayerId;
  readonly read: (mosaic: FieldMosaic, grid: Grid, build: PinnedBuild) => Reader;
}
const share: Recipe['read'] = (mosaic, grid) => converted(numbers(mosaic, grid), percent => percent / 100);

/** @internal */
export const RECIPES: Readonly<Record<Exclude<FieldId, 'top' | 'ridge'>, Recipe>> = {
  climb: { layer: 'thermal-velocity', read: (mosaic, grid) => converted(numbers(mosaic, grid), climbOf) },
  stars: {
    layer: 'star-rating',
    read: (mosaic, grid) => {
      const stars = numbers(mosaic, grid);
      const isForbidden = isEmptyIn(mosaic, mosaic.flags, grid);
      return (lat, lon) => (isForbidden(lat, lon) ? 0 : stars(lat, lon));
    }
  },
  vertical: { layer: 'bl-w', read: numbers },
  cape: {
    layer: 'cape-jkg',
    read: (mosaic, grid, build) => {
      const factor = capeFactor(build);
      return converted(numbers(mosaic, grid), energy => energy * factor);
    }
  },
  sight: { layer: 'visibility', read: numbers },
  gust: { layer: 'wind-gust-10m', read: numbers },
  rain: { layer: 'precip-rate', read: numbers },
  storm: { layer: 'precip-rate', read: (mosaic, grid) => bits(mosaic, grid, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT) },
  /* a cloud base only where there are clouds */
  base: {
    layer: 'surface-lcl-msl',
    read: (mosaic, grid) => {
      const base = numbers(mosaic, grid);
      const tier = bits(mosaic, grid, CLOUD_TIER_MASK, CLOUD_TIER_SHIFT);
      return (lat, lon) => ((tier(lat, lon) ?? 0) >= CLOUD_CUMULUS ? base(lat, lon) : null);
    }
  },
  cover: { layer: 'cloud-cover-total', read: share },
  'low-cloud': { layer: 'cloud-cover-low', read: share }
};

const asField = (read: Reader): Field => ({
  at: (x, y) => {
    const { lat, lon } = latLon([x, y]);
    return read(lat, lon);
  }
});
/** The top of the lift has its own tiles on a finer grid. */
function liftField(maps: MapSource, mapView: MapView, repeat: () => unknown): Reading<Field> {
  const grid = fineGrid(mapView.frame.run.build);
  if (!grid) return blank('failed');
  return maps.read<Field>({
    kind: 'lift',
    key: mapView.frame.name,
    view: mapView.view,
    load: async (signal, hold) => {
      const mosaic = await maps.lift(mapView, signal, hold);
      return mosaic ? asField(liftTops(mosaic, grid)) : blank('failed');
    },
    max: 10,
    repeat
  });
}
export function fieldAt(
  maps: MapSource,
  id: Exclude<FieldId, 'ridge'>,
  ms: number,
  box: Box,
  choice: Choice
): Reading<Field> {
  const seen = maps.viewAt(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  const mapView = seen.value;
  const repeat = (): unknown => fieldAt(maps, id, ms, box, choice);
  if (id === 'top') return liftField(maps, mapView, repeat);
  const { layer, read } = RECIPES[id];
  const { build } = mapView.frame.run;
  const grid = nativeGrid(build);
  /* some models have no visibility, or lack other layers */
  const none = unserved(id === 'sight' ? 'sight' : 'layer');
  if (!grid || !build.manifest.layers.includes(layer)) return none;
  return maps.read<Field>({
    kind: 'field',
    key: `${mapView.frame.name}|${id}`,
    view: mapView.view,
    load: async (signal, hold) => {
      const mosaic = await maps.layer(layer, mapView, signal, hold);
      return mosaic ? asField(read(mosaic, grid, build)) : blank('failed');
    },
    max: 36,
    repeat
  });
}
