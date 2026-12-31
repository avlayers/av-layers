/**
 * One degree of the Alps as a small model, for tests of v2 without a download. The batch job calculates it from the week of `@av/sample`, so
 * the API serves the same tiles, samples and profiles as for any other model.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planWholeDomainGrid, type Grid, type ManifestV5 } from '@av/contracts';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { launchFileKey } from '@av/contracts/launch-file';
import { clockAt } from '@av/feed';
import type { AuxField, IsobaricFrame } from '@av/forecast';
import { xy } from '@av/pilot';
import { ORIGIN, pressureAt, REGION, reliefFrom, sampleHour, terrainOf, Weather } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';
import type { Hour } from '@av/air';
import { mix } from '@av/air/math';
import { buildLaunchFile } from '../../apps/archive/src/launch-file.js';
import { buildForecast } from '../../apps/batch/src/build.js';
import { describeSparseCoverage } from '../../apps/batch/src/coverage.js';
import { sha256 } from '../../apps/batch/src/local-file.js';
import type { ForecastProvider } from '../../apps/batch/src/provider.js';
import { TERRAIN_SOURCE } from '../../apps/batch/src/terrain/contract.js';
import { localTerrainStorage } from '../../apps/batch/src/terrain/local-store.js';
import { writeSparsePreparedTerrain } from '../../apps/batch/src/terrain/sparse.js';
import { nativeSparseMask } from '../../apps/batch/src/whole-domain/coverage.js';
import { siteLaunches } from '../launch-file.js';
import { openLocalPreviewStore, seedLocalBuild } from '../sample-preview.js';
import { ALPS_LEVELS as LEVELS, ALPS_PRODUCT } from './alps-product.js';
import { fillTarget } from './normalized-provider.js';
import { denseFixtureMask } from './whole-domain.js';

const HOUR_MS = 3_600_000;
const KELVIN = 273.15;
const GAS = 287.05;
const GRAVITY = 9.80665;
const CP = 1005;
/** Age of the run, h. The newest one of a server is about as old. */
const AGE = 9;

/** A cell of the grid at an hour, counted from the start of today. */
export interface Cell {
  readonly lat: number;
  readonly lon: number;
  readonly column: number;
  readonly row: number;
  readonly t: number;
}
/** Changes to the weather of the sample week. */
export interface Changes {
  /** Forecast hours to publish, counted from the start of the run. */
  readonly frameHours?: readonly number[];
  readonly hour?: (hour: Hour, cell: Cell) => Hour;
  /** Whether a surface field has no value. */
  readonly isMissing?: (field: string, cell: Cell) => boolean;
}

const assets = sampleAssets();
const relief = reliefFrom(assets.heights);
const weather = new Weather(terrainOf(relief), assets.valleys);
const inside = (v: number, low: number, high: number): number => Math.max(low + 0.004, Math.min(high - 0.004, v));
/** The place, or the nearest one in the region of the sample. */
const near = (lat: number, lon: number) =>
  xy(inside(lat, REGION.south, REGION.north), inside(lon, REGION.west, REGION.east));

const vapour = (celsius: number): number => 6.112 * Math.exp((17.67 * celsius) / (celsius + 243.5));
const standard = (z: number): number => 1013.25 * (1 - (0.0065 * z) / 288.15) ** 5.25588;
interface Column {
  readonly pressure: number;
  readonly z: number[];
  readonly temp: number[];
  readonly rh: number[];
  readonly u: number[];
  readonly v: number[];
  readonly omega: number[];
}
/** The air of an hour at the pressure levels. Below the ground the lowest values continue, as in the files of weather services. */
function columnOf(hour: Hour): Column {
  const pressure = standard(hour.ground);
  const air = [
    { z: hour.ground, temp: hour.temp!, dew: hour.dew!, u: hour.u!, v: hour.v!, up: 0 },
    ...hour.levels.map(({ z, temp, dew, u, v, up }) => ({ z, temp: temp!, dew: dew!, u: u!, v: v!, up: up ?? 0 }))
  ];
  const at = [pressure];
  for (let i = 1; i < air.length; i++)
    at.push(
      at[i - 1]! *
        Math.exp((-GRAVITY * (air[i]!.z - air[i - 1]!.z)) / (GAS * ((air[i]!.temp + air[i - 1]!.temp) / 2 + KELVIN)))
    );
  const out: Column = { pressure, z: [], temp: [], rh: [], u: [], v: [], omega: [] };
  for (const p of LEVELS) {
    let i = 1;
    while (i < air.length - 1 && at[i]! > p) i++;
    const k = Math.log(at[i - 1]! / p) / Math.log(at[i - 1]! / at[i]!);
    const a = air[i - 1]!;
    const b = air[i]!;
    const part = Math.max(0, Math.min(1, k));
    const temp = mix(a.temp, b.temp, part) + (k < 0 ? 0.0065 * -k * (b.z - a.z) : 0);
    out.z.push(mix(a.z, b.z, k));
    out.temp.push(temp + KELVIN);
    out.rh.push(Math.min(100, (100 * vapour(mix(a.dew, b.dew, part))) / vapour(mix(a.temp, b.temp, part))));
    out.u.push(mix(a.u, b.u, part));
    out.v.push(mix(a.v, b.v, part));
    out.omega.push((-mix(a.up, b.up, part) * p * 100 * GRAVITY) / (GAS * (temp + KELVIN)));
  }
  return out;
}

/** Heat flux for the climb rate of the sample, W/m²: the inverse of the Deardorff velocity. */
function heating({ lift, ground, temp, pressure }: Hour & { readonly pressure: number }): number {
  const depth = (lift.top ?? ground) - ground;
  const climb = lift.climb ?? 0;
  if (climb <= 0.05 || depth < 60) return 0;
  const speed = (climb + 1.2) / (3 * Math.cbrt(0.3125));
  const density = (pressure * 100) / (GAS * (temp! + KELVIN));
  return (speed ** 3 * (temp! + KELVIN) * density * CP) / (GRAVITY * depth);
}

/** An hour at one place. */
interface Sample {
  readonly cell: Cell;
  readonly air: Hour;
  readonly column: Column;
  /** Pressure at sea level, Pa. */
  readonly sea: number;
}
type Values = Readonly<Record<string, (sample: Sample) => number>>;
const humidity = ({ air, column }: Sample): number => {
  const e = vapour(air.dew!);
  return (0.622 * e) / (column.pressure - 0.378 * e);
};
const sensible = ({ air, column }: Sample): number => heating({ ...air, pressure: column.pressure });
const SURFACE = {
  terrainM: ({ air }) => air.ground,
  surfacePressurePa: ({ column }) => column.pressure * 100,
  temp2mK: ({ air }) => air.temp! + KELVIN,
  specificHumidity2mKgKg: humidity,
  sensibleHeatFluxWm2: sensible,
  latentHeatFluxWm2: sample => sensible(sample) * 0.4,
  precipitationMmPerHour: ({ air }) => air.rain ?? 0
} satisfies Values;
const AUXILIARY = {
  mslpPa: ({ sea }) => sea,
  u10mMps: ({ air }) => air.u!,
  v10mMps: ({ air }) => air.v!,
  gust10mMps: ({ air }) => air.gust!,
  pblHeightM: ({ air }) => Math.max(120, (air.lift.top ?? air.ground) - air.ground),
  capeJkg: ({ air }) => air.cape ?? 0,
  cloudTotalPct: ({ air: { cover } }) => 100 * Math.max(cover.low ?? 0, cover.mid ?? 0, cover.high ?? 0),
  cloudLowPct: ({ air }) => 100 * (air.cover.low ?? 0),
  cloudMidPct: ({ air }) => 100 * (air.cover.mid ?? 0),
  cloudHighPct: ({ air }) => 100 * (air.cover.high ?? 0),
  visibilityM: ({ air }) => Math.min(60_000, air.sight ?? 30_000)
} satisfies Values;
/** An array for each field, with the values of all places. */
const planesOf = <T extends Values>(values: T, samples: readonly Sample[]) =>
  Object.fromEntries(
    Object.entries(values).map(([name, read]) => [name, Float32Array.from(samples, read)])
  ) as Readonly<Record<keyof T, Float32Array>>;

function provider(cycleMs: number, tOf: (ms: number) => number, grid: Grid, changes: Changes): ForecastProvider {
  const geometry = prepareGridGeometry(grid);
  const cycle = new Date(cycleMs).toISOString();
  const iso = (hour: number) => new Date(cycleMs + hour * HOUR_MS).toISOString();
  const cellOf = (index: number, t: number): Cell => {
    const [column, row] = [index % grid.width, Math.floor(index / grid.width)];
    return { ...geometry.gridToGeographic(column, row)!, column, row, t };
  };
  const frameAt = (hour: number, activeIndices: Uint32Array): IsobaricFrame => {
    const at = cycleMs + hour * HOUR_MS;
    const t = tOf(at);
    const samples = Array.from(activeIndices, (index): Sample => {
      const cell = cellOf(index, t);
      const [x, y] = near(cell.lat, cell.lon);
      const place = { x: x - ORIGIN[0], y: y - ORIGIN[1] };
      const hour = sampleHour(weather, { ...place, t, at, rough: null });
      const air = changes.hour?.(hour, cell) ?? hour;
      return { cell, air, column: columnOf(air), sea: pressureAt(t) * 100 + place.y * 0.12 };
    });
    const noGaps = () => new Uint8Array(samples.length);
    const gapsOf = (name: string) =>
      Uint8Array.from(samples, ({ cell }) => Number(changes.isMissing?.(name, cell) ?? false));
    const noGapsByLevel = () => LEVELS.map(noGaps);
    const levels = (read: (column: Column) => readonly number[]) =>
      LEVELS.map((_, k) => Float32Array.from(samples, ({ column }) => read(column)[k]!));
    const field = (values: Float32Array): AuxField => ({ values, missing: noGaps() });
    const window = { start: iso(hour - 1), end: iso(hour) };
    return {
      cycle,
      hour,
      validAt: iso(hour),
      capturedAt: cycle,
      grid,
      activeIndices,
      ...planesOf(SURFACE, samples),
      pressureLevelsHpa: [...LEVELS],
      hgtM: levels(({ z }) => z),
      tempK: levels(({ temp }) => temp),
      auxSurface: Object.fromEntries(
        Object.entries(planesOf(AUXILIARY, samples)).map(([name, values]) => [name, { values, missing: gapsOf(name) }])
      ),
      auxLevels: {
        rhPercent: levels(({ rh }) => rh).map(field),
        uWindMps: levels(({ u }) => u).map(field),
        vWindMps: levels(({ v }) => v).map(field),
        omegaPaS: levels(({ omega }) => omega).map(field)
      },
      missing: {
        terrain: noGaps(),
        surfacePressure: noGaps(),
        temp2m: noGaps(),
        humidity2m: noGaps(),
        sensibleHeatFlux: noGaps(),
        latentHeatFlux: noGaps(),
        precipitation: noGaps(),
        hgt: noGapsByLevel(),
        temp: noGapsByLevel()
      },
      intervals: {
        profileTime: iso(hour),
        fluxWindow: window,
        precipitationWindow: window,
        fluxSourceWindow: window,
        precipitationSourceWindow: window,
        usedCompanion: false
      },
      receipt: { fixture: true, kind: 'sample-week', source: 'No upstream model; infrastructure test only' }
    };
  };
  return {
    id: 'alps-sample',
    provider: 'SAMPLE invented week; not weather data',
    maxLevels: LEVELS.length,
    open: ({ activeIndices }) =>
      Promise.resolve({
        cycle,
        stats: { fixture: true, networkRequests: 0 },
        close: () => Promise.resolve(),
        acquire: (hour, target) => Promise.resolve(fillTarget(frameAt(hour, activeIndices), target))
      })
  };
}

/** The terrain of the region on the fine grid of the batch job. */
async function domain(out: string) {
  const { fine: grid } = planWholeDomainGrid(ALPS_PRODUCT.grid, ALPS_PRODUCT.terrainSubdivisionFactor!);
  const mask = nativeSparseMask(denseFixtureMask(ALPS_PRODUCT, grid));
  const fine = { mask, ...describeSparseCoverage(mask, ALPS_PRODUCT) };
  const geometry = prepareGridGeometry(grid);
  const cells = mask.coverage.offsets.at(-1)!;
  const heights = new Uint8Array(cells * 4);
  const view = new DataView(heights.buffer);
  for (let index = 0; index < cells; index++) {
    const point = geometry.gridToGeographic(index % grid.width, Math.floor(index / grid.width))!;
    view.setFloat32(index * 4, relief.at(...near(point.lat, point.lon)) ?? 600, true);
  }
  const terrain = await writeSparsePreparedTerrain({
    storage: localTerrainStorage(out),
    grid,
    coverage: mask.coverage,
    coverageDescriptor: fine.bytes,
    source: TERRAIN_SOURCE,
    dataId: sha256('sample ground of the Alps'),
    heights,
    valid: new Uint8Array(cells).fill(1)
  });
  return { fine, terrain };
}

/** The launch file of the build, which is written after it. */
async function addLaunchFile(out: string, persistTo: string, manifest: ManifestV5): Promise<void> {
  const read = async (key: string) => {
    const bytes = await readFile(join(out, key));
    return { bytes, size: bytes.length, etag: sha256(bytes) };
  };
  const { bytes } = await buildLaunchFile(
    {
      head: read,
      get: async (key, range) => {
        const { bytes: all, ...about } = await read(key);
        return { ...about, bytes: range ? all.subarray(range.offset, range.offset + range.length) : all };
      }
    },
    manifest,
    await siteLaunches()
  );
  const store = await openLocalPreviewStore(persistTo);
  await store.put(launchFileKey(manifest.model, manifest.buildId), bytes, {
    httpMetadata: { contentType: 'application/octet-stream' },
    customMetadata: { sha256: sha256(bytes) }
  });
  await store.dispose();
}

/** `start` is the hour at which the run begins, counted from the start of today. Without it the age of the run is the same at any time. */
export async function prepareAlpsData(changes: Changes = {}, start?: number) {
  const root = await mkdtemp(join(tmpdir(), 'av-alps-'));
  const out = join(root, 'output');
  const now = Date.now();
  const clock = clockAt('Europe/Vienna', now);
  const cycleMs = start === undefined ? (Math.floor(now / HOUR_MS) - AGE) * HOUR_MS : clock.ms(start);
  const product = changes.frameHours ? { ...ALPS_PRODUCT, frameHours: changes.frameHours } : ALPS_PRODUCT;
  const manifestPath = await buildForecast({
    out,
    product,
    mask: denseFixtureMask(product, product.grid),
    provider: provider(cycleMs, clock.t, product.grid, changes),
    wholeDomain: await domain(out),
    deriveOptions: { daylightOnly: false },
    numericWind: true
  });
  const seeded = await seedLocalBuild({
    manifestPath,
    persistTo: join(root, 'state'),
    fixture: true,
    trustedProduct: product
  });
  await addLaunchFile(out, seeded.persistTo, seeded.manifest);
  return {
    root,
    persistTo: seeded.persistTo,
    worker: '../../../scripts/fixtures/alps-worker.mjs',
    model: seeded.manifest.model,
    buildId: seeded.manifest.buildId,
    now,
    frames: seeded.manifest.frames.map(({ id, validTime }) => ({ id, validTime })),
    dispose: () => rm(root, { recursive: true, force: true })
  };
}
