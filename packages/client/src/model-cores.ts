import { MODEL_OPTIONS } from '@av/contracts/model-options';
import type { ModelId } from '@av/contracts/publication';

/**
 * Independent model cores: ICON (DWD's global, EU and the MeteoSwiss CH nests), FV3 (GFS, and RRFS on GFS boundaries)
 * and GEM (HRDPS). Models of one core share its physics and often its errors, so their agreement counts once. A WRF
 * run takes the core of the model that forces it.
 */
export type ModelCore = 'icon' | 'fv3' | 'gem';

/** Each published model's own core, and whether its grid is fine enough (3 km or so) to stand for a launch's ground. */
const CORES: Readonly<Record<string, { readonly core: ModelCore; readonly fine: boolean }>> = {
  gfs: { core: 'fv3', fine: false },
  rrfs: { core: 'fv3', fine: true },
  'icon-eu': { core: 'icon', fine: false },
  'icon-ch1': { core: 'icon', fine: true },
  'icon-ch2': { core: 'icon', fine: true },
  icon: { core: 'icon', fine: false },
  hrdps: { core: 'gem', fine: true },
  'av-wrf': { core: 'icon', fine: true },
  'wrf-va-1km': { core: 'fv3', fine: true },
  'wrf-nz-alps-1p5km': { core: 'icon', fine: true }
};

/** The core of `model`: a nested model's is its forcing model's (the manifest's, when it names one). Null for a model this table does not know. */
export function modelCore(model: ModelId, forcingModel?: string): ModelCore | null {
  const option = MODEL_OPTIONS.find(item => item.modelId === model);
  const forcing = forcingModel ?? (option && 'forcingModel' in option ? option.forcingModel : undefined);
  return (forcing !== undefined ? CORES[forcing]?.core : undefined) ?? CORES[model]?.core ?? null;
}

/** Whether `model`'s ground is fine enough to stand for a launch's height where the launch's own is unknown. */
export const isFineModel = (model: ModelId): boolean => CORES[model]?.fine ?? false;

/** @internal The models the table lists, for its completeness test. */
export const CORE_MODELS: readonly string[] = Object.keys(CORES);

/** What splits two models, as the app's Models view and the MCP `compare` tool both judge it. */
export const SPLIT = {
  /** Wind under this is calm: its direction says nothing. */
  calmWindKmh: 9,
  /** Window-compensated gusts this far apart. */
  gustKmh: 10,
  /** Wind directions this far apart. */
  directionDeg: 45,
  /** Tops of lift this far apart. */
  liftTopM: 300,
  /** Stars this far apart. */
  stars: 1.5
} as const;

/** Smallest circular arc (0-360°) spanning `angles`, or null with fewer than two directions. */
export function circularSpreadDeg(angles: readonly number[]): number | null {
  if (angles.length < 2) return null;
  const sorted = [...angles].sort((a, b) => a - b);
  let maxGap = sorted[0]! + 360 - sorted[sorted.length - 1]!;
  for (let i = 1; i < sorted.length; i++) maxGap = Math.max(maxGap, sorted[i]! - sorted[i - 1]!);
  return Math.round(360 - maxGap);
}
