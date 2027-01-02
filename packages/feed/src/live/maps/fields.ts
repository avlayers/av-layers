/** The fields for the colours of the map. */
import type { PinnedBuild } from '@av/client';
import { gridSpacingM } from '@av/contracts/geometry';
import { convergenceTopMps, type LayerId } from '@av/contracts/layers';
import { PRECIP_STORM_MASK, PRECIP_STORM_SHIFT, STAR_HAZARD_MAX, STAR_HAZARD_SHIFT } from '@av/contracts/wind-data';
import { latLon, type Box } from '@av/pilot';
import { topOf } from '@av/air';
import type { Choice, Field, FieldId } from '../../feed.ts';
import { blank, isBlank, unserved, type Blank, type Reading } from '../../reading.ts';
import { shareOf } from '../air.ts';
import { nativeGrid } from '../cells.ts';
import { leveled } from './level.ts';
import type { Hold } from './retained.ts';
import type { MapFrame, MapSource, MapView } from './source.ts';
import { cloudBase, cloudsOf, loadLift, riseOf, type Rising } from './thermals.ts';
import { bits, converted, hasValues, isEmptyIn, lowest, numbers, type LayerTiles, type Reader } from './tiles.ts';

type MapField = Exclude<FieldId, 'ridge'>;
/** Null where there is nothing, undefined where the model has no value. */
type ValueAt = (lat: number, lon: number) => number | null | undefined;
type Load = (maps: MapSource, mapView: MapView, signal: AbortSignal, hold: Hold) => Promise<ValueAt | Blank>;
interface Recipe {
  /** A model without this layer does not have the field. */
  readonly layer: LayerId;
  readonly load: Load;
  /** No cell may lie between two places of the map. */
  readonly isWhole?: true;
  readonly strongest?: (build: PinnedBuild) => number | undefined;
}
const known =
  (read: Reader): ValueAt =>
  (lat, lon) =>
    read(lat, lon) ?? undefined;
type Read = (tiles: LayerTiles, build: PinnedBuild) => ValueAt;
const fromLayer = (layer: LayerId, read: Read): Recipe => ({
  layer,
  async load(maps, mapView, signal, hold) {
    const tiles = await maps.layer(layer, mapView, signal, hold);
    if (!tiles) return blank('failed');
    /* some layers have no values at some hours */
    return hasValues(tiles) ? read(tiles, mapView.frame.run.build) : unserved('layer');
  }
});
const fromLift = (layer: LayerId, value: (lift: Rising) => number | null | undefined): Recipe => ({
  layer,
  async load(maps, mapView, signal, hold) {
    const { at: lift } = await loadLift(maps, mapView, signal, hold, { climb: layer === 'thermal-velocity' });
    return (lat, lon) => value(lift(lat, lon));
  }
});
const plain: Read = tiles => known(numbers(tiles));
/** The mean motion of the air in a cell is smaller on a coarser grid. */
function strongestMotion(build: PinnedBuild): number | undefined {
  const grid = nativeGrid(build);
  return grid ? Math.round(convergenceTopMps(gridSpacingM(grid)) * 10) / 10 : undefined;
}
const share: Read = tiles => known(converted(numbers(tiles), shareOf));

/** @internal */
export const RECIPES: Readonly<Record<MapField, Recipe>> = {
  top: fromLift('usable-lift-msl', topOf),
  rise: fromLift('usable-lift-agl', riseOf),
  climb: fromLift('thermal-velocity', ({ climb }) => climb ?? undefined),
  stars: fromLayer('star-rating', tiles => {
    const stars = known(numbers(tiles));
    const isForbidden = isEmptyIn(tiles);
    const hazards = bits(tiles, STAR_HAZARD_MAX << STAR_HAZARD_SHIFT, STAR_HAZARD_SHIFT);
    return (lat, lon) => {
      if (isForbidden(lat, lon)) return 0;
      const value = stars(lat, lon);
      return value == null ? value : value * (1 - (hazards(lat, lon) ?? 0) / STAR_HAZARD_MAX);
    };
  }),
  vertical: { ...fromLayer('bl-w', plain), strongest: strongestMotion },
  cape: fromLayer('cape-jkg', plain),
  sight: fromLayer('visibility', tiles => known(lowest(tiles))),
  gust: fromLayer('wind-gust-10m', plain),
  rain: fromLayer('precip-rate', plain),
  storm: {
    ...fromLayer('precip-rate', tiles => known(bits(tiles, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT))),
    isWhole: true
  },
  /* a cloud base only where there are clouds */
  base: fromLayer('surface-lcl-msl', tiles => {
    const { base, tier } = cloudBase(tiles);
    return (lat, lon) => {
      const hasNone = cloudsOf(tier(lat, lon)) === 'none';
      return hasNone ? null : (base(lat, lon) ?? undefined);
    };
  }),
  cover: fromLayer('cloud-cover-total', share),
  'low-cloud': fromLayer('cloud-cover-low', share)
};

const asField = (value: ValueAt, { run }: MapFrame, { strongest }: Recipe): Field => ({
  at: (x, y) => {
    const { lat, lon } = latLon([x, y]);
    return value(lat, lon);
  },
  from: run,
  strongest: strongest?.(run.build)
});
/** Where the map reads a field: the area, and the distance between two places in it, world units. */
export interface Places {
  readonly box: Box;
  readonly step: number;
}
export function fieldAt(
  maps: MapSource,
  id: MapField,
  ms: number,
  places: Places,
  choice: Choice,
  immediate = false
): Reading<Field> {
  const recipe = RECIPES[id];
  const seen = maps.viewAt(places.box, ms, choice, recipe.layer);
  if (seen.state !== 'ready') return seen;
  const { frame, view } = seen.value;
  const mapView: MapView = { frame, view: leveled(view, places.step, recipe.isWhole ?? false) };
  return maps.read<Field>({
    kind: 'field',
    blend: true,
    immediate,
    ...mapView,
    what: id,
    load: async (signal, hold) => {
      const value = await recipe.load(maps, mapView, signal, hold);
      return isBlank(value) ? value : asField(value, frame, recipe);
    },
    max: 36,
    repeat: () => fieldAt(maps, id, ms, places, choice)
  });
}
