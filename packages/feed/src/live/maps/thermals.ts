/** Lift and cumulus over a view: for the marks, and for the layers with the top of the lift, climb rates and the cloud base. */
import { CLOUD_CUMULUS, CLOUD_SPREADS, CLOUD_TIER_MASK, CLOUD_TIER_SHIFT } from '@av/contracts/wind-data';
import type { Hour } from '@av/sky';
import { usable } from '../air.ts';
import type { Hold } from './retained.ts';
import type { MapSource, MapView, Optional } from './source.ts';
import { bits, dryLift, lowest, numbers, type DryLift, type LayerTiles, type Reader } from './tiles.ts';

type Lift = Hour['lift'];
/** `cloudTop` is not known. The top is null without lift, and also if it is not known; the climb rate is then 0 or null. */
export type LiftAt = (lat: number, lon: number) => Lift;

/** The kind of cumulus from its number in the API. */
export function cloudsOf(tier: number | null): Lift['clouds'] {
  if (tier === null) return null;
  if (tier < CLOUD_CUMULUS) return 'none';
  return tier === CLOUD_SPREADS ? 'spread' : 'cumulus';
}
/** What the tiles have. @internal */
export interface Thermals {
  readonly dry: (lat: number, lon: number) => DryLift;
  /** Of the thermals, m/s. */
  readonly velocity: Reader;
  /** Condensation level, m above the sea. */
  readonly base: Reader;
  /** Type of cumulus, as numbered by the API. */
  readonly tier: Reader;
}
/** @internal */
export const liftFrom =
  ({ dry, velocity, base: baseAt, tier }: Thermals): LiftAt =>
  (lat, lon) => {
    const base = baseAt(lat, lon);
    const clouds = cloudsOf(tier(lat, lon));
    const hasCumulus = clouds === 'cumulus' || clouds === 'spread';
    const inClearAir = dry(lat, lon);
    const isKnown = inClearAir.isNone || inClearAir.top !== null;
    const lift = usable({
      ...inClearAir,
      velocity: isKnown ? velocity(lat, lon) : null,
      base: hasCumulus ? base : null
    });
    return { ...lift, base, cloudTop: null, clouds };
  };
/** The top for the map: null without lift, undefined if it is not known. */
export const topOf = ({ top, climb }: Lift): number | null | undefined => top ?? (climb === 0 ? null : undefined);
export const cloudBase = (tiles: LayerTiles | null): Pick<Thermals, 'base' | 'tier'> => ({
  base: lowest(tiles),
  tier: bits(tiles, CLOUD_TIER_MASK, CLOUD_TIER_SHIFT)
});
/** Loads the lift over a view. Without one of its tiles it is not known, unless they are `optional`. */
export async function loadLift(
  maps: MapSource,
  mapView: MapView,
  signal: AbortSignal,
  hold: Hold,
  optional: Optional = part => part
): Promise<LiftAt> {
  const [tops, thermal, cloud] = await Promise.all([
    optional(maps.lift(mapView, signal, hold)),
    optional(maps.layer('thermal-velocity', mapView, signal, hold)),
    optional(maps.layer('surface-lcl-msl', mapView, signal, hold))
  ]);
  return liftFrom({ dry: dryLift(tops), velocity: numbers(thermal), ...cloudBase(cloud) });
}
