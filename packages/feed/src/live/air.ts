/** A served hour becomes an `Hour` of @av/sky. The only place that knows what the forecast server calls things. Pure: same frame in, same hour out. */
import { assessHour, boltLevel, pointMapLift, type PinnedBuild, type PointFrame } from '@av/client';
import { cloudBandTops, type LayerId } from '@av/contracts/layers';
import type { Hour, Level, Storm } from '@av/sky';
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

interface When {
  readonly at: number;
  readonly hour: number;
  readonly span: number;
  readonly outlook: boolean;
}
/** null where the server has no ground for the place: outside its grid. `winds` stand in for a profile that was not asked for. */
export function hourFrom(frame: PointFrame, build: PinnedBuild, when: When, winds: readonly Level[] = []): Hour | null {
  const read = (layer: LayerId): number | null => {
    const cell = frame.layers[layer];
    return cell?.status === 'valid' ? cell.value : null;
  };
  const { profile, derived } = frame;
  const lift = pointMapLift(frame, build);
  const ground = profile?.modelTerrainM ?? lift.terrainM;
  if (ground === null) return null;
  const served = profile?.status === 'valid' ? profile.levels : [];
  const velocity = read('thermal-velocity');
  const thermalTop = read('thermal-top-msl');
  const ceiling = derived?.effectiveCloudLimitM ?? null;
  const over = derived?.overdeveloped === true;
  const cape = read('cape-jkg');
  const pressure = profile?.surfacePressureHpa ?? null;
  const native =
    lift.mslM !== null || (lift.msl?.status && lift.msl.status !== 'unavailable')
      ? null
      : usableLiftTopM(
          { terrainM: ground, thermalTopM: thermalTop, thermalVelocityMps: velocity, effectiveCloudLimitM: ceiling },
          SINK_RATE_MPS,
          true
        );
  const lcl = least(ceiling, read('surface-lcl-msl'), over ? (derived?.mixedLayerLclM ?? null) : null);
  const dry = lift.mslM ?? native;
  const rising = velocity !== null && velocity > 0;
  const cloudy =
    rising &&
    lcl !== null &&
    (over || derived?.cloudCapped === true || Math.max(thermalTop ?? -Infinity, dry ?? -Infinity) >= lcl - ALMOST_M);
  const grows = derived?.cuPotentialM ?? 0;
  const parcel = build.manifest.descriptors.layers['cape-jkg']?.definition;
  const factor =
    parcel?.kind === 'cape' && parcel.parcel === 'mixed-layer' ? STAR_RATING_PARAMETERS.mixedLayerCapeFactor : 1;
  const bands = cloudBandTops(build.manifest.model);
  const scale = bands?.ofSurface ? pressure : 1;
  const checks = assessHour(frame, build);
  const storm = boltLevel(checks);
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
    /* the server sends no level when there is no storm; without storm energy it could not have looked */
    storm: storm !== null ? (clamp(Math.round(storm), 0, 3) as Storm) : cape !== null ? 0 : null,
    risks: risksOf(checks),
    cape: cape === null ? null : cape * factor,
    sight: read('visibility'),
    cover: {
      all: share(read('cloud-cover-total')),
      low: share(read('cloud-cover-low')),
      mid: share(read('cloud-cover-mid')),
      high: share(read('cloud-cover-high'))
    },
    bands: {
      low: (bands && scale ? heightOf(bands.lowTop * scale, served) : null) ?? ground + 2000,
      mid: (bands && scale ? heightOf(bands.midTop * scale, served) : null) ?? ground + 6000
    },
    lift: {
      top: dry === null ? null : cloudy && lcl !== null && lcl > ground ? Math.min(dry, lcl) : dry,
      climb: velocity === null ? null : climbOf(velocity),
      base: lcl !== null && lcl > ground ? lcl : null,
      cloudTop: cloudy && lcl !== null ? Math.max(thermalTop ?? lcl, grows > 0 ? lcl + grows : lcl) : null,
      clouds: velocity === null ? null : !cloudy ? 'none' : over ? 'spread' : 'cumulus'
    },
    levels: served.length
      ? served
          .filter(({ heightM }) => heightM !== null && heightM >= ground - 5)
          .map(level => ({
            z: level.heightM!,
            temp: level.temperatureC,
            dew: level.dewPointC,
            u: level.uWindMps,
            v: level.vWindMps,
            up: rise(level)
          }))
          .sort((a, b) => a.z - b.z)
      : winds
  };
}
