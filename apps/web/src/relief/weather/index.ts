/** The weather of the 3D view at one moment, from the same forecast as the map. The air of the hour is read by @av/sky, as for all pictures. */
import { valueOf, type Field, type FieldId } from '@av/feed';
import { FINE, type Conditions, type Puff, type World } from '@av/map/relief';
import { latLon, type Pos } from '@av/pilot';
import { read, stormCloud, type Air, type Hour } from '@av/sky';
import { msOf } from '../../core/clock.ts';
import { chosen, feed } from '../../core/feed.ts';
import { hourAt } from '../../core/forecast.ts';
import { wholeHour } from '../../core/time.ts';
import { conditionsOf } from './conditions.ts';
import { puffsOver, towersOver } from './puffs.ts';

export interface Weather {
  readonly t: number;
  /** The air over the middle; null without a forecast. */
  readonly air: Air | null;
  readonly conditions: Conditions;
  readonly puffs: readonly Puff[];
  /** What the picture cannot show: there is no forecast, or cloud without a height, or no data about cloud. */
  readonly lacks: 'forecast' | 'cloud' | null;
}
/** A field of the map over the area of the view, at a full hour. */
export const fieldOver = (world: World, id: FieldId, t: number) =>
  valueOf(feed().field(id, msOf(wholeHour(t)), world.box(FINE), chosen(), 0));

/** The data of a moment. A field is null while it is loading or missing. */
interface Sources {
  /** Of the middle. Null is missing, undefined is loading. */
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
/** The value of a field at a place, or that of the middle while there is no field. A place without a value has none. */
const valueIn =
  (field: Field | null, middle: number | null) =>
  (at: Pos): number | null =>
    field ? (field.at(...at) ?? null) : middle;

interface Shows {
  /** Lines on the slopes for the top of the lift, cloud base and freezing level. */
  readonly hasLines: boolean;
  readonly hasClouds: boolean;
  readonly hasStorms: boolean;
}
function lackIn({ hour }: Sources, air: Air | null): Weather['lacks'] {
  if (hour === null) return 'forecast';
  return air && (air.missing.has('cloud') || air.unplaced.length > 0) ? 'cloud' : null;
}
export function weatherFrom(world: World, t: number, sources: Sources, shows: Shows): Weather {
  const { hour, tops, bases, storms } = sources;
  const air = hour ? read(hour) : null;
  const topAt = valueIn(tops, air?.lift?.top ?? null);
  const baseAt = valueIn(bases, air?.thermalCloud?.lo ?? null);
  const stormAt = valueIn(storms, air?.storm ?? null);
  const freezing = air?.freezingLevel ?? null;
  const heights: Conditions['heights'] = (x, y) => [topAt([x, y]), baseAt([x, y]), freezing];
  const { hasLines, hasClouds, hasStorms } = shows;
  return {
    t,
    air,
    conditions: conditionsOf({ place: latLon(world.middle), t, air, heights, hasLines }),
    puffs: [
      ...(hasStorms ? towersOver(world, { stormAt, baseAt: at => baseAt(at) ?? (air && stormCloud(air).lo) }) : []),
      ...(hasClouds ? puffsOver(world, { air, stormAt, baseAt }) : [])
    ],
    lacks: lackIn(sources, air)
  };
}
