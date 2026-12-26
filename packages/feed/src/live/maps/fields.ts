/** The fields for the colours of the map. */
import type { FieldMosaic, PinnedBuild } from '@av/client';
import { gridSpacingM, type Grid } from '@av/contracts/geometry';
import { convergenceTopMps, type LayerId } from '@av/contracts/layers';
import { CLOUD_CUMULUS, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT } from '@av/contracts/wind-data';
import { latLon, type Box } from '@av/pilot';
import type { Hour } from '@av/sky';
import type { Choice, Field, FieldId } from '../../feed.ts';
import { blank, isBlank, unserved, type Blank, type Reading } from '../../reading.ts';
import { capeFactor } from '../air.ts';
import { nativeGrid } from '../cells.ts';
import type { Hold } from './retained.ts';
import type { MapSource, MapView } from './source.ts';
import { cloudBase, loadLift, topOf } from './thermals.ts';
import { bits, converted, hasValues, isEmptyIn, lowest, numbers, type Reader } from './tiles.ts';

type MapField = Exclude<FieldId, 'ridge'>;
/** Null where there is nothing, undefined where the model has no value. */
type ValueAt = (lat: number, lon: number) => number | null | undefined;
type Load = (maps: MapSource, mapView: MapView, signal: AbortSignal, hold: Hold) => Promise<ValueAt | Blank>;
interface Recipe {
  /** A model without this layer does not have the field. */
  readonly layer: LayerId;
  readonly load: Load;
  readonly strongest?: (build: PinnedBuild) => number | undefined;
}
const known =
  (read: Reader): ValueAt =>
  (lat, lon) =>
    read(lat, lon) ?? undefined;
type Read = (mosaic: FieldMosaic, grid: Grid, layer: LayerId, build: PinnedBuild) => ValueAt;
const fromLayer = (layer: LayerId, read: Read): Recipe => ({
  layer,
  async load(maps, mapView, signal, hold) {
    const { build } = mapView.frame.run;
    const grid = nativeGrid(build);
    const mosaic = grid && (await maps.layer(layer, mapView, signal, hold));
    if (!mosaic) return blank('failed');
    /* some layers have no values at some hours */
    return hasValues(mosaic) ? read(mosaic, grid, layer, build) : unserved('layer');
  }
});
const fromLift = (layer: LayerId, value: (lift: Hour['lift']) => number | null | undefined): Recipe => ({
  layer,
  async load(maps, mapView, signal, hold) {
    const lift = await loadLift(maps, mapView, signal, hold);
    return lift ? (lat, lon) => value(lift(lat, lon)) : blank('failed');
  }
});
const plain = (mosaic: FieldMosaic, grid: Grid, layer: LayerId): ValueAt => known(numbers(mosaic, grid, layer));
/** The mean motion of the air in a cell is smaller on a coarser grid. */
function strongestMotion(build: PinnedBuild): number | undefined {
  const grid = nativeGrid(build);
  return grid ? Math.round(convergenceTopMps(gridSpacingM(grid)) * 10) / 10 : undefined;
}
const share: Read = (mosaic, grid, layer) => known(converted(numbers(mosaic, grid, layer), percent => percent / 100));

/** @internal */
export const RECIPES: Readonly<Record<MapField, Recipe>> = {
  top: fromLift('usable-lift-msl', topOf),
  climb: fromLift('thermal-velocity', ({ climb }) => climb ?? undefined),
  stars: fromLayer('star-rating', (mosaic, grid, layer) => {
    const stars = plain(mosaic, grid, layer);
    const isForbidden = isEmptyIn(mosaic, grid);
    return (lat, lon) => (isForbidden(lat, lon) ? 0 : stars(lat, lon));
  }),
  vertical: { ...fromLayer('bl-w', plain), strongest: strongestMotion },
  cape: fromLayer('cape-jkg', (mosaic, grid, layer, build) => {
    const factor = capeFactor(build);
    return known(converted(numbers(mosaic, grid, layer), energy => energy * factor));
  }),
  sight: fromLayer('visibility', (mosaic, grid, layer) => known(lowest(mosaic, grid, layer))),
  gust: fromLayer('wind-gust-10m', plain),
  rain: fromLayer('precip-rate', plain),
  storm: fromLayer('precip-rate', (mosaic, grid) => known(bits(mosaic, grid, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT))),
  /* a cloud base only where there are clouds */
  base: fromLayer('surface-lcl-msl', (mosaic, grid) => {
    const { base, tier } = cloudBase(mosaic, grid);
    return (lat, lon) => {
      const kind = tier(lat, lon);
      return kind !== null && kind < CLOUD_CUMULUS ? null : (base(lat, lon) ?? undefined);
    };
  }),
  cover: fromLayer('cloud-cover-total', share),
  'low-cloud': fromLayer('cloud-cover-low', share)
};

const asField = (value: ValueAt, strongest: number | undefined): Field => ({
  at: (x, y) => {
    const { lat, lon } = latLon([x, y]);
    return value(lat, lon);
  },
  strongest
});
export function fieldAt(maps: MapSource, id: MapField, ms: number, box: Box, choice: Choice): Reading<Field> {
  const seen = maps.viewAt(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  const mapView = seen.value;
  const { build } = mapView.frame.run;
  const recipe = RECIPES[id];
  /* some models have no visibility, or lack other layers */
  if (!build.manifest.layers.includes(recipe.layer)) return unserved(id === 'sight' ? 'sight' : 'layer');
  return maps.read<Field>({
    kind: 'field',
    ...mapView,
    what: id,
    load: async (signal, hold) => {
      const value = await recipe.load(maps, mapView, signal, hold);
      return isBlank(value) ? value : asField(value, recipe.strongest?.(build));
    },
    max: 36,
    repeat: () => fieldAt(maps, id, ms, box, choice)
  });
}
