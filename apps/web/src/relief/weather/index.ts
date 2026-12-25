/** The air of the 3D view at one moment: sun, fog, cloud, storms, the lines on the slopes. It reads the same forecast as the flat map. */
import { valueOf, type Field, type FieldId } from '@av/feed';
import { FINE, type Moment, type Puff, type World } from '@av/map/relief';
import { latLon, type Pos } from '@av/pilot';
import { isStormy, read, type Air, type Hour } from '@av/sky';
import { wholeHour } from '../../core/time.ts';
import { chosen, feed, hourAt, msOf } from '../../core/world.ts';
import { momentOf } from './moment.ts';
import { puffsOver, towersOver } from './puffs.ts';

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
  valueOf(feed().field(id, msOf(wholeHour(t)), world.box(FINE), chosen()));

/** What the weather of a moment is made from; null and undefined where nobody knows it, or not yet. */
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
  /** The heights that matter are drawn on the slopes. */
  readonly hasLines: boolean;
  /** Clouds and rain are. */
  readonly isShown: boolean;
}
/** Where the maps have no height for a place, the forecast for the middle counts. */
export function weatherFrom(world: World, t: number, sources: Sources, { hasLines, isShown }: Shows): Weather {
  const { hour = null, tops, bases, storms } = sources;
  const air = hour && read(hour);
  const liftTop = air?.lift?.top ?? 0;
  const baseAt = (at: Pos): number | null => bases?.at(...at) ?? air?.heap?.lo ?? null;
  const heights: Moment['heights'] = (x, y) => {
    const base = baseAt([x, y]);
    return [Math.min(tops?.at(x, y) ?? liftTop, base ?? Infinity), base ?? 0, air?.freeze ?? 0];
  };
  const sky = {
    air,
    stormAt: (at: Pos) => storms?.at(...at) ?? air?.storm ?? 0,
    baseAt: (at: Pos) => baseAt(at) ?? liftTop
  };
  const towers = isStormy(air?.storm) ? towersOver(world, sky) : [];
  return {
    t,
    hour,
    air,
    moment: momentOf({ place: latLon(world.middle), t, hour, air, heights, hasLines }),
    puffs: isShown ? [...towers, ...puffsOver(world, sky)] : [],
    bolts: towers.slice(0, MOST_BOLTS)
  };
}
