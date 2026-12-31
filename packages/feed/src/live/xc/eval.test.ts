import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { createPreparationBudget, type ApiClient, type PinnedBuild } from '@av/client';
import {
  decodeXcTile,
  encodeXcBearing,
  encodeXcKm,
  encodeXcTile,
  XC_CELL_COVERED,
  XC_CELL_LAND,
  XC_FRAME_DAYLIGHT,
  XC_FRAME_HAZARD,
  XC_POLARS
} from '@av/contracts/xc-file';
import { WORLD, xy, type Box } from '@av/pilot';
import { buildOf, HOUR, NO_STORAGE, NOW } from '../../../test/served.ts';
import { utcDay } from '../../../test/xc.ts';
import { clockAt } from '../../clock.ts';
import { valueOf } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import { createRuns } from '../runs/index.ts';
import { createXcTiles, type XcServer } from './tiles.ts';

function setup(build: PinnedBuild, tile: Awaited<ReturnType<typeof decodeXcTile>>) {
  const fetchTile = vi.fn().mockResolvedValue(tile);
  const api = {
    catalog: async () => [
      { model: build.manifest.model, available: true, bounds: [-180, -90, 180, 90], nominalDxMeters: 2200 }
    ],
    latest: async () => build,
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
  const tiles = createXcTiles({
    server,
    requests,
    runs,
    clockOf: () => clockAt('Europe/Vienna', NOW),
    isOnline: () => true,
    fetchTile
  });
  return { tiles, fetchTile };
}

describe('live XC evaluation parity', () => {
  it('flags a single hazardous frame in a short day and selects valid Day peaks >= 10 km across shapes, polars, and wrapped longitudes with 0 extra fetches', async () => {
    vi.useFakeTimers();
    try {
      const dayUtc = Date.UTC(2026, 11, 27, 0, 0, 0);
      const build = buildOf({ model: 'gfs', id: 'short-peak', cycle: dayUtc, hours: [11, 12] });
      const cellFlags = new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND);
      const frameFlags = new Uint8Array(8).fill(XC_FRAME_DAYLIGHT);
      frameFlags[0] |= XC_FRAME_HAZARD; // cell 0: single 11Z hazard + 12Z valid 0 in a 2-hour day -> hazard
      const openKm = [40, 80, 120, 188] as const;
      const closedKm = [25, 55, 85, 140] as const;
      const bearings = [45, 135, 225, 315] as const;
      const tile = await decodeXcTile(
        deflateRawSync(
          encodeXcTile({
            model: 'gfs',
            buildId: 'short-peak',
            z: 0,
            x: 0,
            y: 0,
            bounds: [-5, 42, 15, 52],
            columns: 2,
            rows: 2,
            frames: build.manifest.frames.map(f => f.id),
            activeFrames: [0, 1],
            polars: XC_POLARS,
            cellFlags,
            frameFlags,
            openCodes: openKm.map(km => Uint8Array.from([0, 0, 0, 0, 0, 0, 0, km], encodeXcKm)),
            closedCodes: closedKm.map(km => Uint8Array.from([0, 0, 0, 0, 0, 0, 0, km], encodeXcKm)),
            dirCodes: bearings.map(deg => new Uint8Array(8).fill(encodeXcBearing(deg)))
          })
        )
      );

      const { tiles, fetchTile } = setup(build, tile);
      const [cx, cy] = xy(47, 5);
      const wide: Box = [cx - 40 * 1024, cy - 40 * 1024, cx + 40 * 1024, cy + 40 * 1024];
      for (let i = 0; i < 4; i++) {
        tiles(
          { shape: 'open', window: 'day', polar: 'pg-sport' },
          dayUtc + 12 * HOUR,
          wide,
          { model: null },
          utcDay(dayUtc)
        );
        await vi.advanceTimersByTimeAsync(50);
      }

      const dayField = valueOf(
        tiles(
          { shape: 'open', window: 'day', polar: 'pg-sport' },
          dayUtc + 12 * HOUR,
          wide,
          { model: null },
          utcDay(dayUtc)
        )
      )!;
      // Short day (2 daylight frames): single 11Z hazard in cell 0 reports hazard
      expect(dayField.hazardAt?.(...xy(51.999, -4.999))).toBe(true);

      // Valid peak >= 10 km across both shapes, all 4 polars, and wrapped longitude (x + WORLD)
      const [px, py] = xy(42.001, 14.999);
      for (let p = 0; p < XC_POLARS.length; p++) {
        const polar = XC_POLARS[p]!;
        const fOpen = valueOf(
          tiles({ shape: 'open', window: 'day', polar }, dayUtc + 12 * HOUR, wide, { model: null }, utcDay(dayUtc))
        )!;
        const fTri = valueOf(
          tiles({ shape: 'triangle', window: 'day', polar }, dayUtc + 12 * HOUR, wide, { model: null }, utcDay(dayUtc))
        )!;
        expect(fOpen.at(px, py)).toBeCloseTo(openKm[p]! * 1000, -2);
        expect(fOpen.at(px + WORLD, py)).toBeCloseTo(openKm[p]! * 1000, -2);
        expect(fOpen.peakAt?.(px, py)).toBe(dayUtc + 12 * HOUR);
        expect(fOpen.bearingAt?.(px, py)).toBe(bearings[p]);
        expect(fTri.at(px, py)).toBeCloseTo(closedKm[p]! * 1000, -2);
      }
      expect(fetchTile).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
