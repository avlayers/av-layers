/** Published launch file of an Alpine tile, with a west wind of 5 m/s 750 m above ground by default. */
import { LAUNCH_LAYERS, LAUNCH_READ, type LaunchTile } from '@av/contracts/launch-file';
import type { LatLon } from '@av/pilot';
import { starReasonCode } from '@av/soaring';
import type { LiveRun } from '../src/live/runs/run.ts';
import { PLACE } from './served.ts';

/** Ground of the model, and the launches of a tile. */
export const GROUND = 1000;
export const LAUNCHES: readonly LatLon[] = [0, 0.01, 0.02, 0.03].map(east => ({ ...PLACE, lon: PLACE.lon + east }));
const CLEAN_REASON = starReasonCode({ status: 'valid', stars: 3, factor: 'climb', flags: 0, checks: 0 })!;
/** The values of a layer; the others have 0. */
const VALUES: Partial<Record<(typeof LAUNCH_LAYERS)[number], number>> = {
  'star-rating': 3,
  'star-rating-reason': CLEAN_REASON,
  'wind-10m-u': -2,
  'wind-gust-10m': 6,
  'usable-lift-msl': 2600,
  'usable-lift-agl': 1600,
  'thermal-velocity': 1.8,
  'thermal-top-msl': 2900,
  'surface-lcl-msl': 2700
};
export interface TileSetup {
  readonly ground?: number;
  readonly aloftMps?: number;
  readonly aloftFromDeg?: number;
  readonly values?: Partial<Record<(typeof LAUNCH_LAYERS)[number], number>>;
  readonly states?: Partial<Record<(typeof LAUNCH_LAYERS)[number], number>>;
}
export function tileOf(
  { build: { manifest } }: LiveRun,
  launches: readonly LatLon[],
  setup: TileSetup = {}
): LaunchTile {
  const frames = manifest.frames.map(({ id }) => id);
  /* those that the model has */
  const layers = LAUNCH_LAYERS.filter(layer => manifest.surfaces[0]!.layers.includes(layer));
  const hours = launches.length * frames.length;
  const degrees = (of: (launch: LatLon) => number): Int32Array =>
    Int32Array.from(launches, one => Math.round(of(one) * 1e5));
  const each = (value: number): Float32Array => new Float32Array(hours).fill(value);
  const values = { ...VALUES, ...setup.values };
  const ground = setup.ground ?? GROUND;
  const aloftMps = setup.aloftMps ?? 5;
  const aloftFromDeg = setup.aloftFromDeg ?? 270;
  return {
    ...{ model: manifest.model, buildId: manifest.buildId, sites: 'test', frames, layers },
    ...{ pge: launches.length, osm: 0, latE5: degrees(({ lat }) => lat), lonE5: degrees(({ lon }) => lon) },
    ...{
      groundM: new Float32Array(launches.length).fill(ground),
      aloftMps: each(aloftMps),
      aloftFromDeg: each(aloftFromDeg)
    },
    values: layers.map(layer => each(values[layer] ?? 0)),
    states: layers.map(layer => new Uint8Array(hours).fill(setup.states?.[layer] ?? 0)),
    marks: layers.map(() => new Uint8Array(hours).fill(LAUNCH_READ))
  };
}
