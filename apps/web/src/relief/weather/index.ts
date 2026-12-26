/** The weather of the 3D view at one moment, from the same forecast as the map. */
import { valueOf, type Field, type FieldId } from '@av/feed';
import { FINE, type Conditions, type Puff, type World } from '@av/map/relief';
import { latLon, type Pos } from '@av/pilot';
import { read, type Air, type Hour } from '@av/sky';
import { msOf } from '../../core/clock.ts';
import { chosen, feed } from '../../core/feed.ts';
import { hourAt } from '../../core/forecast.ts';
import { wholeHour } from '../../core/time.ts';
import { conditionsOf } from './conditions.ts';
import { puffsOver, towersOver } from './puffs.ts';

export interface Weather {
  readonly t: number;
  /** Null without a forecast. */
  readonly hour: Hour | null;
  readonly air: Air | null;
  readonly conditions: Conditions;
  readonly puffs: readonly Puff[];
  /** Thunderclouds with a bolt. */
  readonly bolts: readonly Puff[];
}
const MAX_BOLTS = 9;
/** A field of the map over the area of the view, at a full hour. */
export const fieldOver = (world: World, id: FieldId, t: number) =>
  valueOf(feed().field(id, msOf(wholeHour(t)), world.box(FINE), chosen(), 0));

/** The data of a moment. Null is missing, undefined is loading. */
interface Sources {
  readonly hour: Hour | null | undefined;
  readonly tops: Field | null;
  readonly bases: Field | null;
  readonly storms: Field | null;
}
export const sourcesAt = (world: World, t: number): Sources => ({
  hour: hourAt(latLon(world.middle), wholeHour(t)),
  tops: fieldOver(world, 'top', t),
  bases: fieldOver(world, 'base', t),
  storms: fieldOver(world, 'storm', t)
});
interface Shows {
  /** Lines on the slopes for the top of the lift, cloud base and freezing level. */
  readonly hasLines: boolean;
  /** Clouds and rain. */
  readonly isShown: boolean;
}
/** Where the maps have no value for a place, the forecast at the centre counts. */
export function weatherFrom(world: World, t: number, sources: Sources, { hasLines, isShown }: Shows): Weather {
  const { hour = null, tops, bases, storms } = sources;
  const air = hour && read(hour);
  const liftTop = air?.lift?.top ?? 0;
  const baseAt = (at: Pos): number | null => bases?.at(...at) ?? air?.thermalCloud?.lo ?? null;
  const heights: Conditions['heights'] = (x, y) => {
    const base = baseAt([x, y]);
    return [Math.min(tops?.at(x, y) ?? liftTop, base ?? Infinity), base ?? 0, air?.freezingLevel ?? 0];
  };
  const sky = {
    air,
    stormAt: (at: Pos) => storms?.at(...at) ?? air?.storm ?? 0,
    baseAt: (at: Pos) => baseAt(at) ?? liftTop
  };
  const towers = towersOver(world, sky);
  return {
    t,
    hour,
    air,
    conditions: conditionsOf({ place: latLon(world.middle), t, hour, air, heights, hasLines }),
    puffs: isShown ? [...towers, ...puffsOver(world, sky)] : [],
    bolts: towers.slice(0, MAX_BOLTS)
  };
}
