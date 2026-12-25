/** A served hour becomes an `Hour` of @av/sky. The only place that knows what the forecast server calls things. Pure: same frame in, same hour out. */
import { pointMapLift, type PinnedBuild, type PointFrame } from '@av/client';
import { cloudBandTops, type LayerId } from '@av/contracts/layers';
import { cappedPeakNetClimbMps } from '@av/contracts/units';
import type { Hour, Level } from '@av/sky';
import { clamp } from '@av/sky/math';
import { SINK_RATE_MPS, STAR_RATING_PARAMETERS, usableLiftTopM } from '@av/soaring';
import { sideOf, type Pair } from './frames.ts';
import { checksIn, starsIn } from './risks.ts';

/** Best updraft of the Lenschow profile for each m/s of thermal velocity. */
const BEST = 4 * Math.cbrt(0.3125) * 0.75;
/** Net climb in a thermal, after the glider's own sink. */
export const climbOf = (velocity: number): number => Math.max(0, velocity * BEST - SINK_RATE_MPS);
const GAS = 287.05;
const GRAVITY = 9.80665;
const KELVIN = 273.15;
const ALMOST_M = 25;

type Served = NonNullable<PointFrame['profile']>['levels'][number];
/** Vertical wind from the change of pressure, by the hydrostatic rule. */
const rise = ({ omegaPaS, temperatureC, pressureHpa }: Served): number | null =>
  omegaPaS === null || temperatureC === null || !pressureHpa
    ? null
    : (-omegaPaS * GAS * (temperatureC + KELVIN)) / (pressureHpa * 100 * GRAVITY);
/** Height of a pressure, on a log scale through the levels. */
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
const least = (...values: readonly (number | null)[]): number | null => {
  const known = values.filter(v => v !== null);
  return known.length ? Math.min(...known) : null;
};
const share = (percent: number | null): number | null => (percent === null ? null : clamp(percent / 100));

export type Frames = Pair<PointFrame>;
interface When {
  /** Epoch ms, and the hour of the day there. */
  readonly at: number;
  readonly hour: number;
  /** Further ahead than the maps go. */
  readonly rough: boolean;
}
type ReadLayer = (layer: LayerId) => number | null;
const readerOf =
  (frames: Frames, build: PinnedBuild): ReadLayer =>
  layer => {
    const cell = sideOf(layer, frames, build).layers[layer];
    return cell?.status === 'valid' ? cell.value : null;
  };

/** How thermals are served. */
interface Thermals {
  /** m/s; null where nobody knows. */
  readonly velocity: number | null;
  /** Where a glider stops climbing in clear air, m above the sea and above the ground. */
  readonly top: number | null;
  readonly depth: number | null;
  /** The model says that nothing carries. */
  readonly isNone: boolean;
  /** Base of the clouds on them, m above the sea; null without clouds. */
  readonly base: number | null;
}
/** What a glider has of them: they end for it at the base of their own cloud. */
export function usable({ velocity, top, depth, isNone, base }: Thermals): Pick<Hour['lift'], 'top' | 'climb'> {
  if (isNone) return { top: null, climb: 0 };
  return {
    top: top === null || base === null ? top : Math.min(top, base),
    climb: velocity === null ? null : (cappedPeakNetClimbMps(velocity, top, depth, base) ?? 0)
  };
}
/** Thermals in clear air: the map's own top, or the same sum worked out here where the map has no say. */
function thermalsIn(frame: PointFrame, build: PinnedBuild, ground: number, read: ReadLayer): Omit<Thermals, 'base'> {
  const { msl, mslM, aglM } = pointMapLift(frame, build);
  const velocity = read('thermal-velocity');
  const air = {
    terrainM: ground,
    thermalTopM: read('thermal-top-msl'),
    thermalVelocityMps: velocity,
    effectiveCloudLimitM: frame.derived?.effectiveCloudLimitM ?? null
  };
  const top = mslM ?? usableLiftTopM(air, SINK_RATE_MPS, true);
  const depth = aglM ?? (top === null ? null : top - ground);
  return { velocity, top, depth, isNone: msl?.status === 'no-usable-lift' };
}
/** Where thermals condense: the lowest of what the server works out. */
function condensation({ derived }: PointFrame, read: ReadLayer): number | null {
  const spread = derived?.overdeveloped ? derived.mixedLayerLclM : null;
  return least(derived?.effectiveCloudLimitM ?? null, read('surface-lcl-msl'), spread);
}
const NO_CLOUDS = { overdeveloped: false, cloudCapped: false, cuPotentialM: null };
/** Thermals and the clouds on them. */
function liftFrom(frame: PointFrame, build: PinnedBuild, ground: number, read: ReadLayer): Hour['lift'] {
  const { overdeveloped, cloudCapped, cuPotentialM } = frame.derived ?? NO_CLOUDS;
  const thermals = thermalsIn(frame, build, ground, read);
  const { velocity, top } = thermals;
  const lcl = condensation(frame, read);
  /* on the ground a cloud is fog */
  const base = lcl === null ? null : Math.max(lcl, ground);
  const mixed = read('thermal-top-msl');
  const reach = Math.max(mixed ?? -Infinity, top ?? -Infinity);
  const isCloudy = overdeveloped || cloudCapped || (base !== null && reach >= base - ALMOST_M);
  if (base === null || !velocity || !isCloudy) {
    const clouds = velocity === null ? null : 'none';
    return { ...usable({ ...thermals, base: null }), base, cloudTop: null, clouds };
  }
  return {
    ...usable({ ...thermals, base }),
    base,
    cloudTop: Math.max(mixed ?? base, base + Math.max(0, cuPotentialM ?? 0)),
    clouds: overdeveloped ? 'spread' : 'cumulus'
  };
}
/** Tops of the low and the middle clouds, where the model draws its own lines between them. */
function bandsFrom(build: PinnedBuild, ground: number, pressure: number | null, levels: readonly Served[]) {
  const tops = cloudBandTops(build.manifest.model);
  const scale = tops?.ofSurface ? pressure : 1;
  const height = (top: number | undefined) => (top && scale ? heightOf(top * scale, levels) : null);
  return { low: height(tops?.lowTop) ?? ground + 2000, mid: height(tops?.midTop) ?? ground + 6000 };
}
const levelsFrom = (served: readonly Served[], ground: number): Level[] =>
  served
    .flatMap((level): Level[] => {
      const { heightM: z, temperatureC: temp, dewPointC: dew, uWindMps: u, vWindMps: v } = level;
      return z !== null && z >= ground - 5 ? [{ z, temp, dew, u, v, up: rise(level) }] : [];
    })
    .sort((a, b) => a.z - b.z);
/** Energy of a mixed-layer parcel counts as the stars weigh it. */
export function capeFactor({ manifest }: PinnedBuild): number {
  const parcel = manifest.descriptors.layers['cape-jkg']?.definition;
  return parcel?.kind === 'cape' && parcel.parcel === 'mixed-layer' ? STAR_RATING_PARAMETERS.mixedLayerCapeFactor : 1;
}

/** Model terrain, m above sea level; null outside the coverage of the model. */
export const groundIn = (frame: PointFrame, build: PinnedBuild): number | null =>
  frame.profile?.modelTerrainM ?? pointMapLift(frame, build).terrainM;
/** Weather that needs no profile. */
interface Surface extends Pick<Hour, 'rain' | 'storm' | 'risks' | 'lift'> {
  readonly cover: Pick<Hour['cover'], 'all' | 'low'>;
}
export function surfaceFrom(frames: Frames, build: PinnedBuild, ground: number): Surface {
  const read = readerOf(frames, build);
  return {
    rain: read('precip-rate'),
    ...checksIn(frames, build),
    cover: { all: share(read('cloud-cover-total')), low: share(read('cloud-cover-low')) },
    lift: liftFrom(frames.now, build, ground, read)
  };
}
/** null outside the coverage of the model. */
export function hourFrom(frames: Frames, build: PinnedBuild, when: When): Hour | null {
  const { now } = frames;
  const { profile } = now;
  const ground = groundIn(now, build);
  if (ground === null) return null;
  const read = readerOf(frames, build);
  const levels = profile?.status === 'valid' ? profile.levels : [];
  const pressure = profile?.surfacePressureHpa ?? null;
  const cape = read('cape-jkg');
  const surface = surfaceFrom(frames, build, ground);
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
    stars: starsIn(now),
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
