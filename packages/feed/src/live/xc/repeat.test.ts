/** Run-succession `repeat` prefetching tests for live XC tiles. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ApiClient,
  ApiError as ApiErrorCtor,
  createPreparationBudget as CreatePreparationBudget,
  PinnedBuild
} from '@av/client';
import {
  encodeXcBearing,
  encodeXcKm,
  XC_CELL_COVERED,
  XC_CELL_LAND,
  XC_DETAIL_ZOOM,
  XC_FRAME_DAYLIGHT,
  XC_POLARS,
  xcTileAddr,
  xcTileBounds,
  type XcTile
} from '@av/contracts/xc-file';
import { xy, type Box } from '@av/pilot';
import { buildOf, CYCLE, firstHours, HOUR, NO_STORAGE, NOW } from '../../../test/served.ts';
import { clockAt } from '../../clock.ts';
import { valueOf } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import { createRuns } from '../runs/index.ts';
import type { createXcTiles as CreateXcTiles, XcServer } from './tiles.ts';

const fetchXcTile = vi.fn();
let ApiError: typeof ApiErrorCtor;
let createPreparationBudget: typeof CreatePreparationBudget;
let createXcTiles: typeof CreateXcTiles;

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('@av/client/xc', () => ({
    fetchXcTile: (...args: unknown[]) => fetchXcTile(...args) as unknown
  }));
  ({ ApiError, createPreparationBudget } = await import('@av/client'));
  ({ createXcTiles } = await import('./tiles.ts'));
});
beforeEach(() => {
  vi.useFakeTimers();
  fetchXcTile.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => {
  vi.doUnmock('@av/client/xc');
  vi.resetModules();
});

const CLOCK = clockAt('Europe/Vienna', NOW);
const DEFAULT_OPTS = { shape: 'open', window: 'hour', polar: 'pg-sport' } as const;
const ACTIVE_FRAMES = Array.from({ length: 16 }, (_, i) => i);

function boxAround(lat: number, lon: number, degSpan: number): Box {
  const [cx, cy] = xy(lat, lon);
  const half = (degSpan / 2) * 1024;
  return [cx - half, cy - half, cx + half, cy + half];
}

function makeTile(
  build: PinnedBuild,
  {
    z = 0,
    x = 0,
    y = 0,
    bounds = [-180, -60, 180, 60] as readonly [number, number, number, number],
    detailTiles,
    km = 60
  }: {
    z?: number;
    x?: number;
    y?: number;
    bounds?: readonly [number, number, number, number];
    detailTiles?: readonly number[];
    km?: number;
  } = {}
): XcTile {
  const frames = build.manifest.frames.map(f => f.id);
  const cells = 16;
  const openCodes = XC_POLARS.map(() => new Uint8Array(ACTIVE_FRAMES.length * cells).fill(encodeXcKm(km)));
  const closedCodes = XC_POLARS.map(() => new Uint8Array(ACTIVE_FRAMES.length * cells).fill(encodeXcKm(40)));
  const dirCodes = XC_POLARS.map(() => new Uint8Array(ACTIVE_FRAMES.length * cells).fill(encodeXcBearing(90)));
  return {
    model: build.manifest.model,
    buildId: build.manifest.buildId,
    z,
    x,
    y,
    bounds: [...bounds],
    columns: 4,
    rows: 4,
    frames,
    activeFrames: [...ACTIVE_FRAMES],
    polars: [...XC_POLARS],
    ...(detailTiles ? { detailTiles: [...detailTiles] } : {}),
    cellFlags: new Uint8Array(cells).fill(XC_CELL_COVERED | XC_CELL_LAND),
    frameFlags: new Uint8Array(ACTIVE_FRAMES.length * cells).fill(XC_FRAME_DAYLIGHT),
    openCodes,
    closedCodes,
    dirCodes
  };
}

describe('XC tile run succession prefetching', () => {
  it('prefetches overview and detail tiles for a newer run via repeat so renewal does not flash blank', async () => {
    const build1 = buildOf({ model: 'icon-d2', id: 'd2-1', cycle: CYCLE, hours: firstHours(48) });
    const build2 = buildOf({ model: 'icon-d2', id: 'd2-2', cycle: CYCLE + 6 * HOUR, hours: firstHours(48) });
    const build3 = buildOf({ model: 'icon-d2', id: 'd2-3', cycle: CYCLE + 12 * HOUR, hours: firstHours(48) });
    let current = build1;
    const api = {
      catalog: async () => [
        {
          model: 'icon-d2',
          cycle: current.manifest.cycle,
          latestBuildId: current.manifest.buildId,
          expiresAt: current.manifest.expiresAt,
          available: true,
          bounds: [-180, -90, 180, 90],
          nominalDxMeters: 2200
        }
      ],
      latest: async () => current,
      sample: async () => ({ frames: [{ layers: { 'sfc-temp-c': { status: 'ok', value: 20 } } }] }),
      isWithdrawn: () => false
    } as unknown as ApiClient;
    const requests = new RequestCache();
    const runs = createRuns(api, requests, () => NOW, NO_STORAGE);
    const server: XcServer = {
      baseUrl: 'https://example.test',
      request: vi.fn() as unknown as XcServer['request'],
      budget: createPreparationBudget(16 * 1024 * 1024),
      now: () => Date.now(),
      requestTimeoutMs: 10_000
    };
    const tiles = createXcTiles({ server, requests, runs, clockOf: () => CLOCK, isOnline: () => true });
    const t0 = Date.parse(build3.manifest.frames[1]!.validTime);
    const detailAddr = xcTileAddr(47, 11);
    const box = boxAround(47, 11, 20);

    fetchXcTile.mockImplementation(async (_opts: unknown, b: PinnedBuild, req: { z: number; x: number; y: number }) => {
      const km = b.manifest.buildId === 'd2-2' ? 110 : 60;
      if (req.z === 0) return makeTile(b, { detailTiles: [detailAddr], km });
      return makeTile(b, {
        z: XC_DETAIL_ZOOM,
        x: req.x,
        y: req.y,
        bounds: xcTileBounds(XC_DETAIL_ZOOM, req.x, req.y),
        km
      });
    });

    const draw = () => {
      requests.beginDraw();
      const reading = tiles(DEFAULT_OPTS, t0, box, { model: null });
      requests.endDraw();
      return reading;
    };
    for (let i = 0; i < 6; i++) {
      draw();
      await vi.advanceTimersByTimeAsync(50);
    }
    const before = draw();
    expect(before.state).toBe('ready');
    expect(before.state === 'ready' && before.rest).toBeUndefined();
    expect(valueOf(before)!.at(...xy(47, 11))).toBeCloseTo(60_000, -2);

    /* Publish build2: renew() must prefetch BOTH overview and detail tiles for d2-2 before swapping */
    current = build2;
    await runs.renew();

    /* Immediately after renewal, the very next draw returns d2-2 ready (no blank / loading flash) */
    const after = draw();
    expect(after.state).toBe('ready');
    expect(after.state === 'ready' && after.rest).toBeUndefined();
    expect(valueOf(after)!.from.cycle).toBe(CYCLE + 6 * HOUR);
    expect(valueOf(after)!.at(...xy(47, 11))).toBeCloseTo(110_000, -2);

    /* If a newer run's XC tile is still preparing (404 xc-not-ready), renew() rejects and keeps d2-2 */
    current = build3;
    fetchXcTile.mockRejectedValueOnce(new ApiError(404, 'xc-not-ready', 'preparing'));
    await expect(runs.renew()).rejects.toThrow('The newer run did not load');
    expect(valueOf(draw())!.from.cycle).toBe(CYCLE + 6 * HOUR);
  });
});
