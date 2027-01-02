/** Converts an hour from the API to an `Hour` of @av/air. */
import {
  DRY_AIR_GAS_CONSTANT as GAS,
  GRAVITY_MPS2 as GRAVITY,
  PASCALS_PER_HECTOPASCAL as PA_PER_HPA,
  ZERO_CELSIUS_K as KELVIN
} from '@av/thermodynamics/constants';
import { nativeCloud, pointMapLift, type FrameSample, type PinnedBuild, type PointFrame } from '@av/client';
import { cloudBandTops, lowCloudBandTop, type LayerId } from '@av/contracts/layers';
import { cappedPeakNetClimbMps } from '@av/contracts/units';
import { air, mixedUpTo, RULES, type Hour, type Level } from '@av/air';
import { clamp } from '@av/air/math';
import { LENSCHOW_F_MAX, shearedLift, SINK_RATE_MPS, usableLiftTopM } from '@av/soaring';
import { MIXED_LAYER_CAPE_FACTOR } from '@av/soaring/parameters';
import { sideAt, type Pair } from './frames.ts';
import { checksIn } from './risks.ts';

/** Net climb rate in a thermal, minus the sink rate of the glider. @internal */
export const climbOf = (velocity: number): number => Math.max(0, velocity * LENSCHOW_F_MAX - SINK_RATE_MPS);

type Served = NonNullable<PointFrame['profile']>['levels'][number];
/** Vertical wind from the pressure change, by the hydrostatic equation. */
const rise = ({ omegaPaS, temperatureC, pressureHpa }: Served): number | null =>
  omegaPaS === null || temperatureC === null || !pressureHpa
    ? null
    : (-omegaPaS * GAS * (temperatureC + KELVIN)) / (pressureHpa * PA_PER_HPA * GRAVITY);
/** Height of a pressure, interpolated on a log scale between the levels. */
function heightOf(pressure: number, levels: readonly Served[]): number | null {
  const known = levels.flatMap(({ heightM, pressureHpa }) =>
    heightM !== null && pressureHpa ? [{ z: heightM, p: pressureHpa }] : []
  );
  if (known.length < 2) return null;
  let i = 1;
  while (i < known.length - 1 && known[i]!.p > pressure) i++;
  const a = known[i - 1]!;
  const b = known[i]!;
  return a.z + ((b.z - a.z) * Math.log(a.p / pressure)) / Math.log(a.p / b.p);
}
const min = (...values: readonly (number | null)[]): number | null => {
  const known = values.filter(v => v !== null);
  return known.length ? Math.min(...known) : null;
};
/** Percent as a share, also for values a little out of range. */
export const shareOf = (percent: number): number => clamp(percent / 100);
const share = (percent: number | null): number | null => percent && shareOf(percent);

export type Frames = Pair<PointFrame>;
type When = Pick<Hour, 'at' | 'hour' | 'validAt' | 'rough'>;
/** The value of a layer in a frame; null if it is not valid there. */
export function valueIn({ layers }: Pick<FrameSample, 'layers'>, layer: LayerId): number | null {
  const cell = layers[layer];
  return cell?.status === 'valid' ? cell.value : null;
}
type ReadLayer = (layer: LayerId) => number | null;
/** Reads the layers at a moment; rain and gusts are unknown outside the interval they cover. */
const readerOf =
  (frames: Frames, build: PinnedBuild, ms: number): ReadLayer =>
  layer => {
    const frame = sideAt(layer, frames, build, ms);
    return frame && valueIn(frame, layer);
  };

/** Thermals as the API serves them. */
interface Thermals {
  /** m/s; null if not known. */
  readonly velocity: number | null;
  /** Height at which a glider stops climbing in clear air, m above the sea and above the ground. */
  readonly top: number | null;
  readonly depth: number | null;
  /** The model has no usable lift. */
  readonly isNone: boolean;
  /** Cumulus base, m above the sea; null without cumulus. */
  readonly base: number | null;
}
/** The thermals that a glider can use: they end at the cumulus base. */
export function usable({
  velocity,
  top,
  depth,
  isNone,
  base
}: Thermals): Pick<Hour['lift'], 'top' | 'climb' | 'mixed'> {
  if (isNone) return { top: null, climb: 0 };
  const mixed = velocity && top !== null && depth !== null ? mixedUpTo(top, top - depth, velocity) : null;
  return {
    top: top === null || base === null ? top : Math.min(top, base),
    climb: velocity === null ? null : (cappedPeakNetClimbMps(velocity, top, depth, base) ?? 0),
    ...(mixed && { mixed })
  };
}
/** Thermals in clear air. The top is the one of the map, or the same calculation where the map has none. */
function thermalsIn(frame: PointFrame, build: PinnedBuild, ground: number, read: ReadLayer): Omit<Thermals, 'base'> {
  const { msl, mslM, aglM } = pointMapLift(frame, build);
  const velocity = read('thermal-velocity');
  const column = {
    terrainM: ground,
    thermalTopM: read('thermal-top-msl'),
    thermalVelocityMps: velocity,
    effectiveCloudLimitM: frame.derived?.effectiveCloudLimitM ?? null
  };
  const top = mslM ?? usableLiftTopM(column, SINK_RATE_MPS, true);
  const depth = aglM ?? (top === null ? null : top - ground);
  return { velocity, top, depth, isNone: msl?.status === 'no-usable-lift' };
}
/** The condensation level of thermals: the lowest one that the API calculates. */
function condensation({ derived }: PointFrame, read: ReadLayer): number | null {
  const spread = derived?.overdeveloped ? derived.mixedLayerLclM : null;
  return min(derived?.effectiveCloudLimitM ?? null, read('surface-lcl-msl'), spread);
}
/** The base of cumulus, m. A cloud on the ground is fog, so it is not below the ground. */
export const baseOver = (lcl: number, ground: number): number => Math.max(lcl, ground);
const NO_CLOUDS = { overdeveloped: false, cloudCapped: false, cuPotentialM: null };
/** A frame without a profile: the flags of its thermals tell the kind of cumulus, but not how low the base of spreading ones is. */
export function withFlags(frame: PointFrame): PointFrame {
  const { regime, capped } = nativeCloud(frame);
  const heights = { cuPotentialM: null, effectiveCloudLimitM: null, mixedLayerLclM: null };
  return { ...frame, derived: { ...heights, overdeveloped: regime === 'OD', cloudCapped: capped } } as PointFrame;
}
/** Whether the wind tears the thermals, from the ratio of their updraft to the shear, if the API has it. */
function shearIn({ derived }: PointFrame, climb: number | null, rain: number | null): Pick<Hour['lift'], 'torn'> {
  const ratio = derived?.buoyancyShearRatio ?? null;
  /* rain damps the tearing, so without it the answer is open */
  return ratio === null || rain === null ? {} : { torn: shearedLift(climb, ratio, rain) };
}
/** Thermals with their cumulus. */
function cloudyLift(frame: PointFrame, build: PinnedBuild, ground: number, read: ReadLayer): Hour['lift'] {
  const { overdeveloped, cloudCapped, cuPotentialM } = frame.derived ?? NO_CLOUDS;
  const thermals = thermalsIn(frame, build, ground, read);
  const { velocity, top } = thermals;
  const lcl = condensation(frame, read);
  const base = lcl === null ? null : baseOver(lcl, ground);
  const mixed = read('thermal-top-msl');
  const above = velocity && mixed !== null ? { thermals: mixed } : {};
  const reach = Math.max(mixed ?? -Infinity, top ?? -Infinity);
  const isCloudy = overdeveloped || cloudCapped || (base !== null && reach >= base - RULES.cumulusReach);
  if (base === null || !velocity || !isCloudy) {
    /* without the condensation level thermals can have clouds */
    const clouds = velocity === null || (velocity > 0 && base === null) ? null : 'none';
    return { ...usable({ ...thermals, base: null }), ...above, base, cloudTop: null, clouds };
  }
  return {
    ...usable({ ...thermals, base }),
    ...above,
    base,
    cloudTop: Math.max(mixed ?? base, base + Math.max(0, cuPotentialM ?? 0)),
    clouds: overdeveloped ? 'spread' : 'cumulus'
  };
}
function liftFrom(frame: PointFrame, build: PinnedBuild, ground: number, read: ReadLayer): Hour['lift'] {
  const lift = cloudyLift(frame, build, ground, read);
  return { ...lift, ...shearIn(frame, lift.climb, read('precip-rate')) };
}
/** Tops of the low and the middle clouds above the ground, for models that do not tell them, m. */
const USUAL_BANDS = { low: 2000, mid: 6000 };
/** Tops of the low and the middle clouds, at the limits between the cloud layers of the model. Without levels a standard atmosphere is assumed. */
export function bandsFrom(
  { manifest: { model } }: PinnedBuild,
  ground: number,
  pressure: number | null = null,
  levels: readonly Served[] = []
): Hour['bands'] {
  const { lowTop, ofSurface } = lowCloudBandTop(model) ?? {};
  const { midTop } = cloudBandTops(model) ?? {};
  const height = (top: number | undefined, usual: number): number => {
    if (!top) return ground + usual;
    const limit = ofSurface ? top * (pressure ?? air.pressureAt(ground)) : top;
    return heightOf(limit, levels) ?? air.heightAt(limit);
  };
  return { low: height(lowTop, USUAL_BANDS.low), mid: height(midTop, USUAL_BANDS.mid) };
}
/** Tolerate a level just below the reported surface when decoding the model profile. */
const BELOW_GROUND_M = 5;
export const levelsFrom = (served: readonly Served[], ground: number): Level[] =>
  served
    .flatMap((level): Level[] => {
      const { heightM: z, temperatureC: temp, dewPointC: dew, uWindMps: u, vWindMps: v } = level;
      return z !== null && z >= ground - BELOW_GROUND_M ? [{ z, temp, dew, u, v, up: rise(level) }] : [];
    })
    .sort((a, b) => a.z - b.z);
/** The energy of mixed air is less than the one of the most unstable air. The factor is the one of the star rating. */
function capeFactor({ manifest }: PinnedBuild): number {
  const parcel = manifest.descriptors.layers['cape-jkg']?.definition;
  return parcel?.kind === 'cape' && parcel.parcel === 'mixed-layer' ? MIXED_LAYER_CAPE_FACTOR : 1;
}

/** Ground of the model, m above the sea; null outside of its area. */
export const groundIn = (frame: PointFrame, build: PinnedBuild): number | null =>
  frame.profile?.modelTerrainM ?? pointMapLift(frame, build).terrainM;
/** Weather at the surface, without a profile. */
interface Surface extends Pick<Hour, 'rain' | 'storm' | 'risks' | 'stars' | 'lift'> {
  readonly cover: Pick<Hour['cover'], 'all' | 'low'>;
}
export function surfaceFrom(frames: Frames, build: PinnedBuild, ground: number, ms: number): Surface {
  const read = readerOf(frames, build, ms);
  return {
    rain: read('precip-rate'),
    ...checksIn(frames, build, ms),
    cover: { all: share(read('cloud-cover-total')), low: share(read('cloud-cover-low')) },
    lift: liftFrom(frames.now, build, ground, read)
  };
}
/** Null outside of the area of the model. */
export function hourFrom(frames: Frames, build: PinnedBuild, when: When, terrain?: number | null): Hour | null {
  const { now } = frames;
  const { profile } = now;
  const ground = groundIn(now, build) ?? terrain ?? null;
  if (ground === null) return null;
  const read = readerOf(frames, build, when.at);
  const levels = profile?.status === 'valid' ? profile.levels : [];
  const pressure = profile?.surfacePressureHpa ?? null;
  const cape = read('cape-jkg');
  const surface = surfaceFrom(frames, build, ground, when.at);
  return {
    ...when,
    ...surface,
    ground,
    pressure,
    temp: read('sfc-temp-c'),
    dew: read('sfc-dewpoint-c'),
    u: read('wind-10m-u'),
    v: read('wind-10m-v'),
    gust: read('wind-gust-10m'),
    cape: cape === null ? null : cape * capeFactor(build),
    sight: read('visibility'),
    cover: {
      ...surface.cover,
      mid: share(read('cloud-cover-mid')),
      high: share(read('cloud-cover-high'))
    },
    bands: bandsFrom(build, ground, pressure, levels),
    levels: levelsFrom(levels, ground)
  };
}
