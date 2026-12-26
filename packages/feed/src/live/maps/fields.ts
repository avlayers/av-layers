/** The fields for the colours of the map. */
import type { FieldMosaic, PinnedBuild } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { CLOUD_CUMULUS, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT } from '@av/contracts/wind-data';
import { latLon, type Box } from '@av/pilot';
import type { Choice, Field, FieldId } from '../../feed.ts';
import { blank, unserved, type Reading } from '../../reading.ts';
import { capeFactor } from '../air.ts';
import { nativeGrid } from '../cells.ts';
import type { Hold } from './retained.ts';
import type { MapSource, MapView } from './source.ts';
import { cloudBase, loadLift } from './thermals.ts';
import { bits, converted, isEmptyIn, lowest, numbers, type Reader } from './tiles.ts';

type MapField = Exclude<FieldId, 'ridge'>;
type Load = (maps: MapSource, mapView: MapView, signal: AbortSignal, hold: Hold) => Promise<Reader | null>;
/** Null from `load` if the run has no tiles. */
interface Recipe {
  /** A model without this layer does not have the field. */
  readonly layer: LayerId;
  readonly load: Load;
}
type Read = (mosaic: FieldMosaic, grid: Grid, layer: LayerId, build: PinnedBuild) => Reader;
const fromLayer = (layer: LayerId, read: Read = numbers): Recipe => ({
  layer,
  async load(maps, mapView, signal, hold) {
    const { build } = mapView.frame.run;
    const grid = nativeGrid(build);
    const mosaic = grid && (await maps.layer(layer, mapView, signal, hold));
    return mosaic ? read(mosaic, grid, layer, build) : null;
  }
});
const fromLift = (layer: LayerId, part: 'top' | 'climb'): Recipe => ({
  layer,
  async load(maps, mapView, signal, hold) {
    const lift = await loadLift(maps, mapView, signal, hold);
    return lift && ((lat, lon) => lift(lat, lon)[part]);
  }
});
const share: Read = (mosaic, grid, layer) => converted(numbers(mosaic, grid, layer), percent => percent / 100);

/** @internal */
export const RECIPES: Readonly<Record<MapField, Recipe>> = {
  top: fromLift('usable-lift-msl', 'top'),
  climb: fromLift('thermal-velocity', 'climb'),
  stars: fromLayer('star-rating', (mosaic, grid, layer) => {
    const stars = numbers(mosaic, grid, layer);
    const isForbidden = isEmptyIn(mosaic, grid);
    return (lat, lon) => (isForbidden(lat, lon) ? 0 : stars(lat, lon));
  }),
  vertical: fromLayer('bl-w'),
  cape: fromLayer('cape-jkg', (mosaic, grid, layer, build) => {
    const factor = capeFactor(build);
    return converted(numbers(mosaic, grid, layer), energy => energy * factor);
  }),
  sight: fromLayer('visibility', lowest),
  gust: fromLayer('wind-gust-10m'),
  rain: fromLayer('precip-rate'),
  storm: fromLayer('precip-rate', (mosaic, grid) => bits(mosaic, grid, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT)),
  /* a cloud base only where there are clouds */
  base: fromLayer('surface-lcl-msl', (mosaic, grid) => {
    const { base, tier } = cloudBase(mosaic, grid);
    return (lat, lon) => ((tier(lat, lon) ?? 0) >= CLOUD_CUMULUS ? base(lat, lon) : null);
  }),
  cover: fromLayer('cloud-cover-total', share),
  'low-cloud': fromLayer('cloud-cover-low', share)
};

const asField = (read: Reader): Field => ({
  at: (x, y) => {
    const { lat, lon } = latLon([x, y]);
    return read(lat, lon);
  }
});
export function fieldAt(maps: MapSource, id: MapField, ms: number, box: Box, choice: Choice): Reading<Field> {
  const seen = maps.viewAt(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  const mapView = seen.value;
  const { layer, load } = RECIPES[id];
  /* some models have no visibility, or lack other layers */
  if (!mapView.frame.run.build.manifest.layers.includes(layer)) return unserved(id === 'sight' ? 'sight' : 'layer');
  return maps.read<Field>({
    kind: 'field',
    ...mapView,
    what: id,
    load: async (signal, hold) => {
      const read = await load(maps, mapView, signal, hold);
      return read ? asField(read) : blank('failed');
    },
    max: 36,
    repeat: () => fieldAt(maps, id, ms, box, choice)
  });
}
