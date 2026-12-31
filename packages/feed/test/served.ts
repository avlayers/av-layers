/** Runs and frames of the forecast API, with the fields that the feed reads. */
import type { PinnedBuild, PointFrame } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { DEFAULT_PRODUCT, PRODUCTS } from '@av/contracts/models';

export const HOUR = 3_600_000;
export const NOW = Date.UTC(2026, 7, 13, 8);
export const CYCLE = Date.UTC(2026, 7, 13, 0);
export const PLACE = { lat: 47.1, lon: 11.3 };
/** All answers are from the server. */
export const NO_STORAGE = { setStored() {}, isListStored: () => false };
/** Frames for the first hours of a run. */
export const firstHours = (count: number): readonly number[] => Array.from({ length: count }, (_, i) => i + 1);

/** Cells of a quarter degree for the whole world. */
const WORLD_GRID: Grid = {
  ...{ kind: 'regular-latlon', lon0: -180, lat0: 90, dx: 0.25, dy: -0.25 },
  ...{ width: 1440, height: 721, earthRadiusM: 6_371_229, wrapLongitude: true }
};

interface Run {
  readonly model: string;
  readonly id: string;
  readonly cycle: number;
  /** Hours after the start of the run with a frame, and the number of them on the map. */
  readonly hours: readonly number[];
  readonly shown?: number;
  readonly grid?: Grid;
  /** Hours of rain and gusts before each frame; the step from the frame before by default. */
  readonly intervalHours?: number;
}
/** Values for the interval that a frame ends, not for its moment. */
const INTERVALS = {
  'precip-rate': { timeSupport: 'interval-mean' },
  'wind-gust-10m': { timeSupport: 'interval-maximum' }
};
export const buildOf = ({
  model,
  id,
  cycle,
  hours,
  shown = hours.length,
  grid = WORLD_GRID,
  intervalHours
}: Run): PinnedBuild => {
  const time = (h: number): string => new Date(cycle + h * HOUR).toISOString();
  const { layers } = PRODUCTS.find(({ modelId }) => modelId === model) ?? DEFAULT_PRODUCT;
  return {
    expiresAtMs: NOW + 48 * HOUR,
    manifest: {
      model,
      buildId: id,
      cycle: new Date(cycle).toISOString(),
      createdAt: new Date(cycle + 4 * HOUR).toISOString(),
      expiresAt: new Date(NOW + 48 * HOUR).toISOString(),
      mapFrameCount: shown,
      layers,
      method: { id: 'm', hash: 'h' },
      source: {},
      frames: hours.map((h, i) => ({
        id: `f${h}`,
        validTime: time(h),
        intervalStart: time(intervalHours === undefined ? (hours[i - 1] ?? h - 1) : h - intervalHours),
        intervalEnd: time(h)
      })),
      surfaces: [{ kind: 'native', grid, layers, profiles: {} }],
      descriptors: { layers: INTERVALS, bounds: [-180, -90, 180, 90] }
    }
  } as unknown as PinnedBuild;
};

export const valid = (value: number) => ({
  status: 'valid',
  value,
  support: 0,
  interpolated: true,
  surfaceId: 'native'
});
type Values = Readonly<Record<string, unknown>>;
const LAYERS: Values = {
  'wind-10m-u': valid(-2),
  'wind-10m-v': valid(0),
  'wind-gust-10m': valid(6),
  'precip-rate': valid(0),
  'sfc-temp-c': valid(20),
  'sfc-dewpoint-c': valid(8),
  'thermal-velocity': valid(1.8),
  'thermal-top-msl': valid(2900),
  'surface-lcl-msl': valid(2600),
  'cape-jkg': valid(100),
  'storm-level': valid(0),
  'cloud-cover-total': valid(40),
  'cloud-cover-low': valid(30)
};
/** Height, m, pressure, hPa, and temperature, °C, of each level. */
const LEVELS = [
  [1200, 880, 18],
  [2000, 800, 12],
  [3000, 710, 4]
] as const;
/** A frame of an average afternoon. */
export const frameOf = (id: string, layers: Values = {}, change: Values = {}): PointFrame =>
  ({
    id,
    validTime: '',
    intervalStart: null,
    intervalEnd: null,
    layers: { ...LAYERS, ...layers },
    profile: {
      status: 'valid',
      modelTerrainM: 1000,
      surfacePressureHpa: 900,
      levels: LEVELS.map(([heightM, pressureHpa, temperatureC]) => ({
        heightM,
        pressureHpa,
        temperatureC,
        dewPointC: 2,
        uWindMps: -3,
        vWindMps: 1,
        omegaPaS: -1
      }))
    },
    derived: {
      effectiveCloudLimitM: null,
      mixedLayerLclM: null,
      cuPotentialM: 300,
      overdeveloped: false,
      cloudCapped: true
    },
    ...change
  }) as unknown as PointFrame;
