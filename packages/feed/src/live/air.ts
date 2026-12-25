/** A served hour becomes an `Hour` of @av/sky. The only place that knows what the forecast server calls things. Pure: same frame in, same hour out. */
import { assessHour, boltLevel, pointMapLift, type PinnedBuild, type PointFrame } from '@av/client';
import { cloudBandTops, type LayerId } from '@av/contracts/layers';
import type { Hour, Level, Risks, Storm } from '@av/sky';
import { clamp } from '@av/sky/math';
import { SINK_RATE_MPS, STAR_RATING_PARAMETERS, usableLiftTopM } from '@av/soaring';
import { risksOf } from './risks.ts';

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

/** The two frames that stand for a moment (frames.ts); mostly they are the same one. */
export interface Frames {
  readonly now: PointFrame;
  readonly next: PointFrame;
}
interface When {
  /** Epoch ms, and the hour of the day there. */
  readonly at: number;
  readonly hour: number;
  /** Further ahead than the maps go. */
  readonly rough: boolean;
}
type ReadLayer = (layer: LayerId) => number | null;
/** Rain and gusts that stand for the time up to a frame come from the next one, everything else from the nearest. */
const readerOf =
  ({ now, next }: Frames, { manifest }: PinnedBuild): ReadLayer =>
  layer => {
    const support = manifest.descriptors.layers[layer]?.timeSupport;
    const { layers } = support === 'interval-mean' || support === 'interval-maximum' ? next : now;
    const cell = layers[layer];
    return cell?.status === 'valid' ? cell.value : null;
  };

/** The top a glider can use: the map's own number, or the same sum worked out here where the map has no say. */
function usableTop(frame: PointFrame, build: PinnedBuild, terrainM: number, read: ReadLayer): number | null {
  const { mslM, msl } = pointMapLift(frame, build);
  if (mslM !== null) return mslM;
  if (msl?.status && msl.status !== 'unavailable') return null;
  const air = {
    terrainM,
    thermalTopM: read('thermal-top-msl'),
    thermalVelocityMps: read('thermal-velocity'),
    effectiveCloudLimitM: frame.derived?.effectiveCloudLimitM ?? null
  };
  return usableLiftTopM(air, SINK_RATE_MPS, true);
}
/** Where thermals condense: the lowest of what the server works out. */
function condensation({ derived }: PointFrame, read: ReadLayer): number | null {
  const spread = derived?.overdeveloped ? derived.mixedLayerLclM : null;
  return least(derived?.effectiveCloudLimitM ?? null, read('surface-lcl-msl'), spread);
}
const NO_CLOUDS = { overdeveloped: false, cloudCapped: false, cuPotentialM: null };
/** Thermals and the clouds on them. */
function liftFrom(frame: PointFrame, ground: number, top: number | null, read: ReadLayer): Hour['lift'] {
  const { overdeveloped, cloudCapped, cuPotentialM } = frame.derived ?? NO_CLOUDS;
  const velocity = read('thermal-velocity');
  const lcl = condensation(frame, read);
  const base = lcl !== null && lcl > ground ? lcl : null;
  if (velocity === null) return { top, climb: null, base, cloudTop: null, clouds: null };
  const climb = climbOf(velocity);
  const mixed = read('thermal-top-msl');
  const reach = Math.max(mixed ?? -Infinity, top ?? -Infinity);
  const isCloudy = overdeveloped || cloudCapped || reach >= (lcl ?? 0) - ALMOST_M;
  if (lcl === null || velocity <= 0 || !isCloudy) return { top, climb, base, cloudTop: null, clouds: 'none' };
  return {
    top: top === null || base === null ? top : Math.min(top, base),
    climb,
    base,
    cloudTop: Math.max(mixed ?? lcl, lcl + Math.max(0, cuPotentialM ?? 0)),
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

/** Storms and showers stand for the time up to the next frame; strong wind, low cloud and what may grow for the nearest one. */
function risksIn(
  { now, next }: Frames,
  build: PinnedBuild
): { readonly bolt: number | null; readonly risks: Risks | null } {
  const coming = assessHour(next, build);
  const risks = risksOf(coming);
  const here = now === next ? risks : risksOf(assessHour(now, build));
  return { bolt: boltLevel(coming), risks: here && risks && { ...here, storm: risks.storm, showers: risks.showers } };
}
/** null where the server has no ground for the place: outside its grid. */
export function hourFrom(frames: Frames, build: PinnedBuild, when: When): Hour | null {
  const { now } = frames;
  const { profile } = now;
  const ground = profile?.modelTerrainM ?? pointMapLift(now, build).terrainM;
  if (ground === null) return null;
  const read = readerOf(frames, build);
  const levels = profile?.status === 'valid' ? profile.levels : [];
  const pressure = profile?.surfacePressureHpa ?? null;
  const cape = read('cape-jkg');
  const { bolt, risks } = risksIn(frames, build);
  /* the server sends no level when there is no storm; without storm energy it could not have looked */
  const quiet = cape === null ? null : 0;
  return {
    ...when,
    ground,
    pressure,
    temp: read('sfc-temp-c'),
    dew: read('sfc-dewpoint-c'),
    u: read('wind-10m-u'),
    v: read('wind-10m-v'),
    gust: read('wind-gust-10m'),
    rain: read('precip-rate'),
    storm: bolt === null ? quiet : (clamp(Math.round(bolt), 0, 3) as Storm),
    risks,
    cape: cape === null ? null : cape * capeFactor(build),
    sight: read('visibility'),
    cover: {
      all: share(read('cloud-cover-total')),
      low: share(read('cloud-cover-low')),
      mid: share(read('cloud-cover-mid')),
      high: share(read('cloud-cover-high'))
    },
    bands: bandsFrom(build, ground, pressure, levels),
    lift: liftFrom(now, ground, usableTop(now, build, ground, read), read),
    levels: levelsFrom(levels, ground)
  };
}
