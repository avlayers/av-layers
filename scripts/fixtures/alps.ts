/**
 * A forecast over one degree of the Alps, made from the invented week of `@av/sample` by the real batch. Its tiles, samples and profiles are
 * therefore exactly what the API serves for a real model, over real mountains, without a download. For tests of the new front end.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planWholeDomainGrid, type Grid } from '@av/contracts';
import { prepareGridGeometry } from '@av/contracts/geometry';
import type { AuxField, IsobaricFrame } from '@av/forecast';
import { clockAt } from '@av/feed';
import { xy } from '@av/pilot';
import { createWeather, ORIGIN, REGION, reliefFrom, sampleHour } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';
import type { Hour } from '@av/sky';
import { mix } from '@av/sky/math';
import { buildForecast } from '../../apps/batch/src/build.js';
import { describeSparseCoverage } from '../../apps/batch/src/coverage.js';
import { sha256 } from '../../apps/batch/src/local-file.js';
import type { ForecastProvider } from '../../apps/batch/src/provider.js';
import { TERRAIN_SOURCE } from '../../apps/batch/src/terrain/contract.js';
import { localTerrainStorage } from '../../apps/batch/src/terrain/local-store.js';
import { writeSparsePreparedTerrain } from '../../apps/batch/src/terrain/sparse.js';
import { nativeSparseMask } from '../../apps/batch/src/whole-domain/coverage.js';
import { seedLocalBuild } from '../sample-preview.js';
import { ALPS_LEVELS as LEVELS, ALPS_PRODUCT } from './alps-product.js';
import { fillTarget } from './normalized-provider.js';
import { denseFixtureMask } from './whole-domain.js';

const HOUR_MS = 3_600_000;
const KELVIN = 273.15;
const GAS = 287.05;
const GRAVITY = 9.80665;
const CP = 1005;
/** Hours before now that the run started, so the day so far is in it. */
const STARTED = 9;

const assets = sampleAssets();
const relief = reliefFrom(assets.heights);
const weather = createWeather(relief, assets.valleys);
const inside = (v: number, low: number, high: number): number => Math.max(low + 0.004, Math.min(high - 0.004, v));
/** The sample ends at the region's border; beyond it the nearest place stands in. */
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
/** The levels of an hour, read at fixed pressures. Below the ground the lowest values go on, as weather services do it. */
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

/** Heating that makes thermals climb as the sample says: the Deardorff velocity turned around. */
function heating({ lift, ground, temp, pressure }: Hour & { readonly pressure: number }): number {
  const depth = (lift.top ?? ground) - ground;
  const climb = lift.climb ?? 0;
  if (climb <= 0.05 || depth < 60) return 0;
  const speed = (climb + 1.2) / (3 * Math.cbrt(0.3125));
  const density = (pressure * 100) / (GAS * (temp! + KELVIN));
  return (speed ** 3 * (temp! + KELVIN) * density * CP) / (GRAVITY * depth);
}

function provider(cycleMs: number, tOf: (ms: number) => number, grid: Grid): ForecastProvider {
  const geometry = prepareGridGeometry(grid);
  const cycle = new Date(cycleMs).toISOString();
  return {
    id: 'alps-sample',
    provider: 'SAMPLE invented week; not weather data',
    maxLevels: LEVELS.length,
    async open({ activeIndices }) {
      const places = Array.from(activeIndices, index => {
        const point = geometry.gridToGeographic(index % grid.width, Math.floor(index / grid.width))!;
        const at = near(point.lat, point.lon);
        return [at[0] - ORIGIN[0], at[1] - ORIGIN[1]] as const;
      });
      return {
        cycle,
        stats: { fixture: true, networkRequests: 0 },
        close: async () => {},
        async acquire(hour, target) {
          const n = places.length;
          const plane = () => new Float32Array(n);
          const none = () => new Uint8Array(n);
          const levels = () => LEVELS.map(plane);
          const holes = () => LEVELS.map(none);
          const ms = cycleMs + hour * HOUR_MS;
          const t = tOf(ms);
          const iso = (offset: number) => new Date(cycleMs + offset * HOUR_MS).toISOString();
          const surface = {
            terrainM: plane(),
            surfacePressurePa: plane(),
            temp2mK: plane(),
            specificHumidity2mKgKg: plane(),
            sensibleHeatFluxWm2: plane(),
            latentHeatFluxWm2: plane(),
            precipitationMmPerHour: plane()
          };
          const aux = {
            mslpPa: plane(),
            u10mMps: plane(),
            v10mMps: plane(),
            gust10mMps: plane(),
            pblHeightM: plane(),
            capeJkg: plane(),
            cloudTotalPct: plane(),
            cloudLowPct: plane(),
            cloudMidPct: plane(),
            cloudHighPct: plane(),
            visibilityM: plane()
          };
          const hgt = levels();
          const temp = levels();
          const rh = levels();
          const u = levels();
          const v = levels();
          const omega = levels();
          places.forEach(([x, y], i) => {
            const air = sampleHour(weather, x, y, t, ms, false);
            const column = columnOf(air);
            const sensible = heating({ ...air, pressure: column.pressure });
            const e = vapour(air.dew!);
            const low = air.cover.low ?? 0;
            const high = air.cover.high ?? 0;
            surface.terrainM[i] = air.ground;
            surface.surfacePressurePa[i] = column.pressure * 100;
            surface.temp2mK[i] = air.temp! + KELVIN;
            surface.specificHumidity2mKgKg[i] = (0.622 * e) / (column.pressure - 0.378 * e);
            surface.sensibleHeatFluxWm2[i] = sensible;
            surface.latentHeatFluxWm2[i] = sensible * 0.4;
            surface.precipitationMmPerHour[i] = air.rain ?? 0;
            aux.mslpPa[i] = weather.pressure(t) * 100 + y * 0.12;
            aux.u10mMps[i] = air.u!;
            aux.v10mMps[i] = air.v!;
            aux.gust10mMps[i] = air.gust!;
            aux.pblHeightM[i] = Math.max(120, (air.lift.top ?? air.ground) - air.ground);
            aux.capeJkg[i] = air.cape ?? 0;
            aux.cloudLowPct[i] = 100 * low;
            aux.cloudMidPct[i] = 0;
            aux.cloudHighPct[i] = 100 * high;
            aux.cloudTotalPct[i] = 100 * Math.max(low, high);
            aux.visibilityM[i] = Math.min(60_000, air.sight ?? 30_000);
            LEVELS.forEach((_, k) => {
              hgt[k]![i] = column.z[k]!;
              temp[k]![i] = column.temp[k]!;
              rh[k]![i] = column.rh[k]!;
              u[k]![i] = column.u[k]!;
              v[k]![i] = column.v[k]!;
              omega[k]![i] = column.omega[k]!;
            });
          });
          const field = (values: Float32Array): AuxField => ({ values, missing: none() });
          const window = { start: iso(hour - 1), end: iso(hour) };
          const frame: IsobaricFrame = {
            cycle,
            hour,
            validAt: iso(hour),
            capturedAt: cycle,
            grid,
            activeIndices,
            ...surface,
            pressureLevelsHpa: [...LEVELS],
            hgtM: hgt,
            tempK: temp,
            auxSurface: Object.fromEntries(Object.entries(aux).map(([id, values]) => [id, field(values)])),
            auxLevels: {
              rhPercent: rh.map(field),
              uWindMps: u.map(field),
              vWindMps: v.map(field),
              omegaPaS: omega.map(field)
            },
            missing: {
              terrain: none(),
              surfacePressure: none(),
              temp2m: none(),
              humidity2m: none(),
              sensibleHeatFlux: none(),
              latentHeatFlux: none(),
              precipitation: none(),
              hgt: holes(),
              temp: holes()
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
          return fillTarget(frame, target);
        }
      };
    }
  };
}

/** The real ground of the region, on the batch's fine grid. */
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

export async function prepareAlpsData() {
  const root = await mkdtemp(join(tmpdir(), 'av-alps-'));
  const out = join(root, 'output');
  const now = Date.now();
  const cycleMs = (Math.floor(now / HOUR_MS) - STARTED) * HOUR_MS;
  const clock = clockAt('Europe/Vienna', now);
  const manifestPath = await buildForecast({
    out,
    product: ALPS_PRODUCT,
    mask: denseFixtureMask(ALPS_PRODUCT, ALPS_PRODUCT.grid),
    provider: provider(cycleMs, clock.t, ALPS_PRODUCT.grid),
    wholeDomain: await domain(out),
    deriveOptions: { daylightOnly: false },
    numericWind: true
  });
  const seeded = await seedLocalBuild({
    manifestPath,
    persistTo: join(root, 'state'),
    fixture: true,
    trustedProduct: ALPS_PRODUCT
  });
  return {
    root,
    persistTo: seeded.persistTo,
    worker: 'alps-fixture-worker.ts',
    model: seeded.manifest.model,
    buildId: seeded.manifest.buildId,
    now,
    frames: seeded.manifest.frames.map(({ id, validTime }) => ({ id, validTime })),
    dispose: () => rm(root, { recursive: true, force: true })
  };
}
