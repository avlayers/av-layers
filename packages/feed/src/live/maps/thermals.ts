/** Lift and cumulus over a view: for the marks, and for the layers with the top of the lift, climb rates and the cloud base. */
import { SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';
import { CLOUD_CUMULUS, CLOUD_SPREADS, CLOUD_TIER_MASK, CLOUD_TIER_SHIFT } from '@av/contracts/wind-data';
import { topOf, type Hour } from '@av/air';
import { usable } from '../air.ts';
import type { Hold } from './retained.ts';
import type { MapSource, MapView, Optional } from './source.ts';
import { bits, dryLift, lowest, numbers, type DryLift, type LayerTiles, type Reader } from './tiles.ts';

type Lift = Hour['lift'];
/**
 * `cloudTop` is not known. The top is null without lift, and also if it is not known; the climb rate is then 0 or null. The top can be above the
 * base where only the flag of the thermals tells that cumulus spread.
 */
export type LiftAt = (lat: number, lon: number) => Lift;
/** Lift with the ground that it starts from, m above the sea. */
export type Rising = Lift & { readonly ground: number | null };
type RisingAt = (lat: number, lon: number) => Rising;

/** The kind of cumulus from its number in the API. */
export function cloudsOf(tier: number | null): Lift['clouds'] {
  if (tier === null) return null;
  if (tier < CLOUD_CUMULUS) return 'none';
  return tier === CLOUD_SPREADS ? 'spread' : 'cumulus';
}
/**
 * The flag tells of spreading cumulus that the tier does not have. If the flag is not known, cumulus can spread, and a tier without them does
 * not rule them out.
 */
function withFlag(clouds: Lift['clouds'], spreads: number | null): Lift['clouds'] {
  if (spreads === 0) return clouds;
  return spreads || clouds === 'cumulus' || clouds === 'spread' ? 'spread' : null;
}
/** What the tiles have. @internal */
export interface Thermals {
  readonly dry: (lat: number, lon: number) => DryLift;
  /** Of the thermals, m/s. */
  readonly velocity: Reader;
  /** Not 0 where their cumulus spread, null if it is not known. A cell can have this without cumulus in its `tier`. */
  readonly spreads: Reader;
  /** Condensation level, m above the sea. */
  readonly base: Reader;
  /** Type of cumulus, as numbered by the API. */
  readonly tier: Reader;
}
/** Only a tier with cumulus limits lift. The spread flag alone does not. */
const limit = (clouds: Lift['clouds'], base: number | null) =>
  clouds === 'cumulus' || clouds === 'spread' ? base : null;

/** @internal */
export const liftFrom =
  ({ dry, velocity, spreads, base: baseAt, tier }: Thermals): RisingAt =>
  (lat, lon) => {
    const base = baseAt(lat, lon);
    const fromTier = cloudsOf(tier(lat, lon));
    const inClearAir = dry(lat, lon);
    const isKnown = inClearAir.isNone || inClearAir.top !== null;
    const lift = usable({
      ...inClearAir,
      velocity: isKnown ? velocity(lat, lon) : null,
      base: limit(fromTier, base)
    });
    const clouds = withFlag(fromTier, spreads(lat, lon));
    const { top, depth } = inClearAir;
    return { ...lift, base, cloudTop: null, clouds, ground: top === null || depth === null ? null : top - depth };
  };
/** The top of the lift above the ground: null without lift, undefined if it is not known. */
export function riseOf(lift: Rising): number | null | undefined {
  const top = topOf(lift);
  if (top == null) return top;
  return lift.ground === null ? undefined : top - lift.ground;
}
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
): Promise<RisingAt> {
  const [tops, thermal, cloud] = await Promise.all([
    optional(maps.lift(mapView, signal, hold)),
    optional(maps.layer('thermal-velocity', mapView, signal, hold)),
    optional(maps.layer('surface-lcl-msl', mapView, signal, hold))
  ]);
  const spreads = bits(thermal, SUPPORT_OVERDEVELOPED, 0);
  return liftFrom({ dry: dryLift(tops), velocity: numbers(thermal), spreads, ...cloudBase(cloud) });
}

/** Top-wind selection needs the cap and its actual base, including equality in clear air.
 * Velocity cannot change a known top. Without one only an explicit no-lift cell selects the surface. */
export async function loadWindTop(maps: MapSource, view: MapView, signal: AbortSignal, hold: Hold, averaged: boolean) {
  const [tops, cloud] = await Promise.all([
    maps.lift(view, signal, hold, averaged),
    maps.layer('surface-lcl-msl', view, signal, hold)
  ]);
  const dry = dryLift(tops);
  const { base, tier } = cloudBase(cloud);
  return (lat: number, lon: number) => {
    const at = base(lat, lon);
    const lift = usable({ ...dry(lat, lon), velocity: null, base: limit(cloudsOf(tier(lat, lon)), at) });
    return { top: topOf(lift), base: at };
  };
}
