/** Shared XC route and tile test fixture builders for live XC feed tests. */
import { vi } from 'vitest';
import { createPreparationBudget, type ApiClient, type PinnedBuild } from '@av/client';
import {
  encodeXcBearing,
  encodeXcKm,
  XC_CELL_COVERED,
  XC_CELL_LAND,
  XC_FRAME_DAYLIGHT,
  XC_POLARS,
  type XcTile
} from '@av/contracts/xc-file';
import type { XcDay } from '@av/contracts/xc-day';
import type { RouteEstimateResponse } from '@av/contracts/xc-route';
import { xy, type Box } from '@av/pilot';
import { clockAt } from '../src/clock.ts';
import { RequestCache } from '../src/live/requests.ts';
import { createRuns } from '../src/live/runs/index.ts';
import { createXcTiles, type XcServer } from '../src/live/xc/tiles.ts';
import { buildOf, CYCLE, firstHours, HOUR, NO_STORAGE, NOW, PLACE } from './served.ts';

export const DEFAULT_XC_OPTS = { shape: 'open', window: 'hour', polar: 'pg-sport' } as const;

/** The UTC date of a moment. */
export const utcDay = (ms: number): XcDay => {
  const date = Math.floor(ms / (24 * HOUR));
  return { date, noonMs: (date * 24 + 12) * HOUR };
};

export function boxAround(lat: number, lon: number, degSpan: number): Box {
  const [cx, cy] = xy(lat, lon);
  const half = (degSpan / 2) * 1024;
  return [cx - half, cy - half, cx + half, cy + half];
}

type Planes = Required<Pick<XcTile, 'cellFlags' | 'frameFlags' | 'openCodes' | 'closedCodes' | 'dirCodes'>>;
type TestTile = Partial<
  Pick<XcTile, 'z' | 'x' | 'y' | 'bounds' | 'columns' | 'rows' | 'activeFrames' | 'detailTiles'>
> & {
  fill?: (args: Planes & { cells: number }) => void;
};

export function makeXcTestTile(build: PinnedBuild, options: TestTile = {}): XcTile {
  const { z = 0, x = 0, y = 0, columns = 4, rows = 4 } = options;
  const { activeFrames = [0, 1, 2], detailTiles, fill } = options;
  const bounds = options.bounds ?? ([-180, -60, 180, 60] as const);
  const frames = build.manifest.frames.map(f => f.id);
  const cells = columns * rows;
  const cellFlags = new Uint8Array(cells).fill(XC_CELL_COVERED | XC_CELL_LAND);
  const frameFlags = new Uint8Array(activeFrames.length * cells).fill(XC_FRAME_DAYLIGHT);
  const openCodes = XC_POLARS.map((_, p) => new Uint8Array(activeFrames.length * cells).fill(encodeXcKm(40 + p * 20)));
  const closedCodes = XC_POLARS.map((_, p) =>
    new Uint8Array(activeFrames.length * cells).fill(encodeXcKm(25 + p * 15))
  );
  const dirCodes = XC_POLARS.map(() => new Uint8Array(activeFrames.length * cells).fill(encodeXcBearing(90)));
  fill?.({ cellFlags, frameFlags, openCodes, closedCodes, dirCodes, cells });
  return {
    model: build.manifest.model,
    buildId: build.manifest.buildId,
    z,
    x,
    y,
    bounds: [...bounds],
    columns,
    rows,
    frames,
    activeFrames: [...activeFrames],
    polars: [...XC_POLARS],
    ...(detailTiles ? { detailTiles: [...detailTiles] } : {}),
    cellFlags,
    frameFlags,
    openCodes,
    closedCodes,
    dirCodes
  };
}

type TileArgs = Parameters<ReturnType<typeof createXcTiles>>;
type ReadArgs = [...how: [TileArgs[0], TileArgs[1], TileArgs[2], TileArgs[3]], day?: XcDay];

export function createXcTestHarness(
  fetchXcTile: ReturnType<typeof vi.fn>,
  {
    builds,
    zone = 'Europe/Vienna',
    online = true,
    budgetBytes = 16 * 1024 * 1024
  }: {
    builds?: readonly PinnedBuild[];
    /** The time zone of the places in view. */
    zone?: string;
    online?: boolean;
    budgetBytes?: number;
  } = {}
) {
  const list = builds ?? [buildOf({ model: 'icon-d2', id: 'd2-1', cycle: CYCLE, hours: firstHours(48) })];
  const byModel = new Map(list.map(b => [b.manifest.model as string, b]));
  const api = {
    catalog: async () =>
      [...byModel.keys()].map(model => ({
        model,
        available: true,
        bounds: [-180, -90, 180, 90],
        nominalDxMeters: model === 'gfs' ? 28_000 : 2200
      })),
    latest: async (model: string) => byModel.get(model),
    sample: async () => ({ frames: [{ layers: { 'sfc-temp-c': { status: 'ok', value: 20 } } }] }),
    isWithdrawn: () => false
  } as unknown as ApiClient;
  const requests = new RequestCache();
  const runs = createRuns(api, requests, () => NOW, NO_STORAGE);
  const budget = createPreparationBudget(budgetBytes);
  const evictCache = vi.fn();
  const server: XcServer = {
    baseUrl: 'https://example.test',
    request: vi.fn() as unknown as XcServer['request'],
    budget,
    now: () => Date.now(),
    requestTimeoutMs: 10_000,
    evictCache
  };
  let isOnline = online;
  const read = createXcTiles({
    server,
    requests,
    runs,
    clockOf: () => clockAt(zone, NOW),
    isOnline: () => isOnline,
    fetchTile: fetchXcTile as unknown as NonNullable<Parameters<typeof createXcTiles>[0]['fetchTile']>
  });
  const tiles = (...[opts, ms, box, choice, day = utcDay(ms)]: ReadArgs) => read(opts, ms, box, choice, day);
  return {
    build: list[0]!,
    tiles,
    requests,
    budget,
    evictCache,
    async settle(opts: Parameters<typeof tiles>[0], ms: number, box: Box, day?: XcDay) {
      for (let i = 0; i < 4; i++) {
        tiles(opts, ms, box, { model: null }, day);
        await vi.advanceTimersByTimeAsync(50);
      }
      return tiles(opts, ms, box, { model: null }, day);
    },
    setOnline: (v: boolean) => {
      isOnline = v;
    }
  };
}

export const sampleResponse = (t0: number): RouteEstimateResponse => ({
  version: 1,
  model: 'icon-d2',
  buildId: 'd2-1',
  origin: { lat: PLACE.lat, lon: PLACE.lon, groundM: 1200 },
  localSolarDate: '2026-07-15',
  polar: 'pg-sport',
  trimSpeedKmh: 39,
  routes: [
    {
      mode: 'fai',
      closed: true,
      startFrame: 'f001',
      durationMinutes: 180,
      distanceKm: 72.4,
      xcMultiplier: 1.4,
      xcPoints: 101.4,
      legShares: [0.34, 0.33, 0.33],
      legSpeedsKmh: [21.6, 28.8, 25.2],
      launchDwellSeconds: 600,
      startTime: new Date(t0).toISOString(),
      arrivalTime: new Date(t0 + 3 * HOUR).toISOString(),
      averageSpeedKmh: 24.1,
      cruxClearanceM: 500,
      meanClimbMps: 2.1,
      robustLate30m: true,
      domainClipped: false,
      turnpoints: [
        { lat: PLACE.lat + 0.001, lon: PLACE.lon + 0.001, name: 'Launch' },
        { lat: PLACE.lat + 0.1, lon: PLACE.lon + 0.1 },
        { lat: PLACE.lat + 0.1, lon: PLACE.lon - 0.1 },
        { lat: PLACE.lat + 0.001, lon: PLACE.lon + 0.001, name: 'Launch' }
      ]
    }
  ],
  summary: {
    maxOpenKm: 90,
    maxFaiTriangleKm: 72.4,
    maxFlatTriangleKm: 64,
    maxOutAndReturnKm: 58,
    recommendedMode: 'fai',
    bestStartFrame: 'f001',
    bestBearingDeg: 90,
    unflyableReason: null
  }
});
