/** The air of the 3D view at one moment: sun, fog, cloud, storms, the lines on the slopes. It reads the same forecast as the flat map. */
import { valueOf, type FieldId } from '@av/feed';
import { FINE, type Moment, type Puff, type World } from '@av/map/relief';
import { latLon, type Pos } from '@av/pilot';
import { read, type Air, type Hour } from '@av/sky';
import { S } from '../../core/state.ts';
import { wholeHour } from '../../core/time.ts';
import { chosen, feed, weekOf } from '../../core/world.ts';
import { isStormy, momentOf } from './moment.ts';
import { puffsOver, towersOver } from './puffs.ts';

export { NO_MOMENT } from './moment.ts';

export interface Weather {
  readonly t: number;
  /** null where nobody knows it. */
  readonly hour: Hour | null;
  readonly air: Air | null;
  readonly moment: Moment;
  readonly puffs: readonly Puff[];
  /** The towers that get a bolt. */
  readonly bolts: readonly Puff[];
}
const MOST_BOLTS = 9;
/** A field of the map over the square, at a whole hour. */
export const fieldOver = (world: World, id: FieldId, t: number) =>
  valueOf(feed().field(id, wholeHour(t), world.box(FINE), chosen()));

/** The heights that matter over any place of the square. Where the maps have none, the forecast for its middle counts. */
function heightsOver(world: World, t: number, air: Air | null) {
  const tops = fieldOver(world, 'top', t);
  const bases = fieldOver(world, 'base', t);
  const liftTop = air?.lift?.top ?? 0;
  const heapBase = air?.heap?.lo ?? null;
  const topAt = (at: Pos): number => tops?.at(...at) ?? liftTop;
  const baseAt = (at: Pos): number | null => bases?.at(...at) ?? heapBase;
  return { topAt, baseAt, liftTop, freeze: air?.freeze ?? 0 };
}
/** `hasLines`: the heights that matter are drawn on the slopes. */
export function weatherAt(world: World, t: number, hasLines: boolean): Weather {
  const place = latLon(world.middle);
  const hour = valueOf(weekOf(place))?.at(wholeHour(t)) ?? null;
  const air = hour && read(hour);
  const { topAt, baseAt, liftTop, freeze } = heightsOver(world, t, air);
  const heights: Moment['heights'] = (x, y) => {
    const base = baseAt([x, y]);
    return [Math.min(topAt([x, y]), base ?? Infinity), base ?? 0, freeze];
  };
  const storms = fieldOver(world, 'storm', t);
  const sky = {
    air,
    stormAt: (at: Pos) => storms?.at(...at) ?? air?.storm ?? 0,
    baseAt: (at: Pos) => baseAt(at) ?? liftTop
  };
  const towers = isStormy(air) ? towersOver(world, sky) : [];
  const isShown = S.map.cloud || S.map.rain || S.pane !== null;
  return {
    t,
    hour,
    air,
    moment: momentOf({ place, t, hour, air, heights, hasLines }),
    puffs: isShown ? [...towers, ...puffsOver(world, sky)] : [],
    bolts: towers.slice(0, MOST_BOLTS)
  };
}
