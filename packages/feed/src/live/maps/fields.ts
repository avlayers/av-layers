/** The colours of the map. */
import type { FieldMosaic, MosaicBox, PinnedBuild } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import {
  CLOUD_CUMULUS,
  CLOUD_TIER_MASK,
  CLOUD_TIER_SHIFT,
  PRECIP_STORM_MASK,
  PRECIP_STORM_SHIFT,
  STAR_HAZARD_SHIFT
} from '@av/contracts/wind-data';
import { latLon, type Box } from '@av/pilot';
import type { Choice, Field, FieldId } from '../../feed.ts';
import { blank, mapReading, unserved, type Reading } from '../../reading.ts';
import { capeFactor, climbOf } from '../air.ts';
import type { Door, Look } from './door.ts';
import { bits, changed, fineGrid, liftTops, nativeGrid, numbers, type Reader } from './tiles.ts';

/** Which served layer a colour is made of, and how its numbers become ours. */
interface Recipe {
  readonly layer: LayerId;
  readonly read: (mosaic: FieldMosaic, grid: Grid, build: PinnedBuild) => Reader;
}
const share: Recipe['read'] = (mosaic, grid) => changed(numbers(mosaic, grid), percent => percent / 100);
/** In a cell where at least half of the hour's hazards forbid flying, of 15 parts, there are no stars. */
const HAZARDS = 15;
const FORBIDDEN = 8;

const RECIPES: Readonly<Record<Exclude<FieldId, 'top' | 'ridge'>, Recipe>> = {
  climb: { layer: 'thermal-velocity', read: (mosaic, grid) => changed(numbers(mosaic, grid), climbOf) },
  stars: {
    layer: 'star-rating',
    read: (mosaic, grid) => {
      const stars = numbers(mosaic, grid);
      const hazard = bits(mosaic, grid, HAZARDS << STAR_HAZARD_SHIFT, STAR_HAZARD_SHIFT);
      return (lat, lon) => ((hazard(lat, lon) ?? 0) >= FORBIDDEN ? 0 : stars(lat, lon));
    }
  },
  vertical: { layer: 'bl-w', read: numbers },
  cape: {
    layer: 'cape-jkg',
    read: (mosaic, grid, build) => {
      const factor = capeFactor(build);
      return changed(numbers(mosaic, grid), energy => energy * factor);
    }
  },
  sight: { layer: 'visibility', read: numbers },
  gust: { layer: 'wind-gust-10m', read: numbers },
  rain: { layer: 'precip-rate', read: numbers },
  storm: { layer: 'precip-rate', read: (mosaic, grid) => bits(mosaic, grid, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT) },
  /* a base only where there are clouds to have one */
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
interface Held {
  readonly mosaic: MosaicBox;
  readonly field: Field;
}
const drop = ({ mosaic }: Held): void => mosaic.release();
const fieldOf = (answer: Reading<Held>): Reading<Field> => mapReading(answer, ({ field }) => field);

/** The top of lift comes from tiles of its own, on a finer grid. */
function liftField(door: Door, look: Look, again: () => unknown): Reading<Field> {
  const grid = fineGrid(look.shot.run.build);
  if (!grid) return blank('failed');
  return fieldOf(
    door.ask<Held>({
      kind: 'lift',
      about: look.shot.name,
      view: look.view,
      load: async signal => {
        const mosaic = await door.lift(look, signal);
        return mosaic ? { mosaic, field: asField(liftTops(mosaic, grid)) } : blank('failed');
      },
      drop,
      most: 10,
      again
    })
  );
}
export function fieldAt(
  door: Door,
  id: Exclude<FieldId, 'ridge'>,
  ms: number,
  box: Box,
  choice: Choice
): Reading<Field> {
  const seen = door.look(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  const look = seen.value;
  const again = (): unknown => fieldAt(door, id, ms, box, choice);
  if (id === 'top') return liftField(door, look, again);
  const { layer, read } = RECIPES[id];
  const { build } = look.shot.run;
  const grid = nativeGrid(build);
  /* not every model says how far you can see, and some lack more */
  const none = unserved(id === 'sight' ? 'sight' : 'layer');
  if (!grid || !build.manifest.layers.includes(layer)) return none;
  return fieldOf(
    door.ask<Held>({
      kind: 'field',
      about: `${look.shot.name}|${id}`,
      view: look.view,
      load: async signal => {
        const mosaic = await door.layer(layer, look, signal);
        return mosaic ? { mosaic, field: asField(read(mosaic, grid, build)) } : blank('failed');
      },
      drop,
      most: 36,
      again
    })
  );
}
