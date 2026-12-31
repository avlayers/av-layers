/** Live XC tiles (`0/0/0` overview + `5/x/y` detail) and `/route-estimate` XC task reader. */
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@av/client';
import { xcDayOf } from '@av/client/xc-sample';
import {
  decodeXcTile,
  encodeXcBearing,
  encodeXcKm,
  encodeXcTile,
  XC_CELL_COVERED,
  XC_DETAIL_ZOOM,
  XC_FRAME_DAYLIGHT,
  XC_FRAME_HAZARD,
  XC_FRAME_UNAVAILABLE,
  xcTileAddr,
  xcTileBounds,
  type XcTile
} from '@av/contracts/xc-file';
import { WORLD, xy, type Box } from '@av/pilot';
import { buildOf, CYCLE, firstHours, HOUR } from '../../../test/served.ts';
import {
  boxAround,
  createXcTestHarness,
  DEFAULT_XC_OPTS as DEFAULT_OPTS,
  makeXcTestTile as makeTile
} from '../../../test/xc.ts';
import { hasFailed, valueOf } from '../../reading.ts';

const fetchXcTile = vi.fn();
const harness = (opts?: Parameters<typeof createXcTestHarness>[1]) => createXcTestHarness(fetchXcTile, opts);

beforeEach(() => {
  vi.useFakeTimers();
  fetchXcTile.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('live XC tiles', () => {
  it('decodes flags, polars, shapes, bearings and makes 0 extra HTTP calls on scrub/mode/wing toggles', async () => {
    const h = harness();
    const t0 = Date.parse(h.build.manifest.frames[10]!.validTime);
    const t1 = Date.parse(h.build.manifest.frames[11]!.validTime);
    const ov = makeTile(h.build, {
      bounds: [8, 45, 16, 49],
      columns: 4,
      rows: 2,
      activeFrames: [10, 11],
      fill: ({ cellFlags, frameFlags, openCodes, closedCodes, dirCodes, cells }) => {
        /* cell 0: land + valid; cell 1: water; cell 2: hazard at frame 0; cell 3: unavailable at frame 0 */
        cellFlags[1] = XC_CELL_COVERED; // water
        frameFlags[2] = XC_FRAME_DAYLIGHT | XC_FRAME_HAZARD;
        frameFlags[3] = XC_FRAME_DAYLIGHT | XC_FRAME_UNAVAILABLE;
        /* frame 1 cell 0 has higher open km (120) and bearing 225° */
        openCodes[1]![cells + 0] = encodeXcKm(120);
        closedCodes[1]![cells + 0] = encodeXcKm(80);
        dirCodes[1]![cells + 0] = encodeXcBearing(225);
      }
    });
    fetchXcTile.mockResolvedValue(ov);
    const wide = boxAround(47, 12, 80); // > 45° span -> overview only

    expect(h.tiles(DEFAULT_OPTS, t0, wide, { model: null }).state).toBe('loading');
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(50);
      h.tiles(DEFAULT_OPTS, t0, wide, { model: null });
    }
    await vi.advanceTimersByTimeAsync(50);

    const r0 = h.tiles(DEFAULT_OPTS, t0, wide, { model: null });
    expect(r0.state).toBe('ready');
    expect(fetchXcTile).toHaveBeenCalledTimes(1);
    const f0 = valueOf(r0)!;
    expect(f0.approximate).toBe(false);
    /* cell 0 (top-left: slightly inside lat 49, lon 8 to avoid Web Mercator rounding outside bounds) */
    const [x0, y0] = xy(48.999, 8.001);
    expect(f0.at(x0, y0)).toBeCloseTo(60_000, -2); // pg-sport default 40 + 1*20 = 60 km
    expect(f0.bearingAt?.(x0, y0)).toBe(90);
    /* water cell 1 -> null */
    expect(f0.at(...xy(48.99, 8 + 8 / 3))).toBeNull();
    /* hazard cell 2 -> at() null, hazardAt() true */
    const [xh, yh] = xy(48.99, 8 + 16 / 3);
    expect(f0.at(xh, yh)).toBeNull();
    expect(f0.hazardAt?.(xh, yh)).toBe(true);
    /* unavailable cell 3 -> undefined (triggers no-data hatch) */
    expect(f0.at(...xy(48.99, 15.99))).toBeUndefined();
    /* outside bounds -> undefined */
    expect(f0.at(...xy(40, 2))).toBeUndefined();

    /* Switching hour, shape, window, and polar produces ZERO additional fetches */
    const r1 = h.tiles({ shape: 'triangle', window: 'hour', polar: 'hang-glider' }, t1, wide, { model: null });
    expect(r1.state).toBe('ready');
    expect(valueOf(r1)!.at(x0, y0)).toBeCloseTo(70_000, -2); // closedCodes[3] = 25 + 3*15 = 70 km
    const rDay = h.tiles({ shape: 'open', window: 'day', polar: 'pg-sport' }, t0, wide, { model: null });
    expect(rDay.state).toBe('ready');
    expect(valueOf(rDay)!.at(x0, y0)).toBeCloseTo(120_000, -3);
    expect(valueOf(rDay)!.peakAt?.(x0, y0)).toBe(t1);
    expect(valueOf(rDay)!.bearingAt?.(x0, y0)).toBe(225);
    expect(fetchXcTile).toHaveBeenCalledTimes(1);
  });

  it('frames local solar day at 03:00 per 15° longitude zone on a global overview tile', async () => {
    const startUtc = Date.UTC(2026, 6, 15, 0, 0, 0);
    const build = buildOf({ model: 'gfs', id: 'gfs-1', cycle: startUtc, hours: firstHours(48) });
    const h = harness({ builds: [build] });
    /* firstHours(48) starts at cycle + 1h, so index 0 = 01:00 UTC, index 9 = 10:00 UTC, index 25 = 02:00 UTC (+1d).
       At refMs = 2026-07-15 12:00 UTC:
       - Lon 0° (03:00–03:00 UTC window): includes index 9 (10:00 UTC) and index 25 (02:00 UTC +1d), EXCLUDES index 0 (01:00 UTC).
       - Lon +150° (+10h, 17:00 UTC prev day to 17:00 UTC today): includes index 0 (01:00 UTC) and index 9 (10:00 UTC), EXCLUDES index 25 (02:00 UTC +1d). */
    const ov = makeTile(build, {
      bounds: [-180, -60, 180, 60],
      columns: 3,
      rows: 2,
      activeFrames: [0, 9, 25],
      fill: ({ openCodes, cells }) => {
        openCodes[1]!.fill(encodeXcKm(150), 0, cells); // frame index 0 (01:00 UTC) = 150 km
        openCodes[1]!.fill(encodeXcKm(50), cells, 2 * cells); // frame index 1 (10:00 UTC) = 50 km
        openCodes[1]!.fill(encodeXcKm(200), 2 * cells, 3 * cells); // frame index 2 (02:00 UTC +1d) = 200 km
      }
    });
    fetchXcTile.mockResolvedValue(ov);
    const globalBox = boxAround(0, 0, 180);
    const refMs = startUtc + 12 * HOUR;
    for (let i = 0; i < 4; i++) {
      h.tiles({ shape: 'open', window: 'day', polar: 'pg-sport' }, refMs, globalBox, { model: null });
      await vi.advanceTimersByTimeAsync(50);
    }

    const field = valueOf(
      h.tiles({ shape: 'open', window: 'day', polar: 'pg-sport' }, refMs, globalBox, { model: null })
    )!;
    expect(field.at(...xy(0, 0))).toBe(200_000); // Lon 0° sees Frame 26 (200 km)
    expect(field.at(...xy(0, 150))).toBe(150_000); // Lon +150° sees Frame 1 (150 km), excludes Frame 26
    /* The 02:00 next-day peak leaves the window exactly when the map rounds into zone +1. */
    for (const lon of [7.499, 7.501, 7.499]) {
      const point = xy(0, lon);
      expect(field.at(...point)).toBe(lon < 7.5 ? 200_000 : 50_000);
      expect(field.peakAt?.(...point)).toBe(startUtc + (lon < 7.5 ? 26 : 10) * HOUR);
    }
    expect(fetchXcTile).toHaveBeenCalledTimes(1);
  });

  it('reads one chosen date in Los Angeles from any clock', async () => {
    const start = Date.UTC(2026, 6, 14);
    const build = buildOf({ model: 'gfs', id: 'gfs-1', cycle: start, hours: firstHours(72) });
    const h = harness({ builds: [build] });
    /* 21:00 UTC on 14 and 15 July */
    fetchXcTile.mockResolvedValue(
      makeTile(build, {
        activeFrames: [20, 44],
        fill: ({ openCodes, dirCodes, cells }) => {
          openCodes[1]!.fill(encodeXcKm(30), 0, cells).fill(encodeXcKm(90), cells);
          dirCodes[1]!.fill(encodeXcBearing(90), 0, cells).fill(encodeXcBearing(225), cells);
        }
      })
    );
    const world = boxAround(0, 0, 180);
    const opts = { ...DEFAULT_OPTS, window: 'day' } as const;
    await h.settle(opts, start + 36 * HOUR, world);
    const at = xy(37, -118);
    for (const zone of ['America/Los_Angeles', 'Europe/Paris', 'Asia/Tokyo']) {
      const day = xcDayOf('2026-07-15', zone);
      const field = valueOf(h.tiles(opts, day.noonMs, world, { model: null }, day))!;
      expect([field.at(...at), field.bearingAt?.(...at), field.peakAt?.(...at)]).toEqual([
        90_000,
        225,
        start + 45 * HOUR
      ]);
    }
  });

  it('loads up to 6 background detail tiles when zoomed in, tracks approximate in Field key, and wraps antimeridian', async () => {
    const h = harness();
    const t0 = Date.parse(h.build.manifest.frames[0]!.validTime);
    /* Populate 8 detail tiles near antimeridian (tx=31 and tx=0, ty=10..13) */
    const addrs: number[] = [];
    for (const tx of [31, 0]) for (const ty of [10, 11, 12, 13]) addrs.push((tx << 8) | ty);
    const ov = makeTile(h.build, { detailTiles: addrs });
    const resolveDetails: (() => void)[] = [];
    fetchXcTile.mockImplementation(
      (_opts: unknown, _b: unknown, req: { z: number; x: number; y: number; priority?: string }) => {
        if (req.z === 0) return Promise.resolve(ov);
        expect(req.priority).toBe('background');
        return new Promise<XcTile>(resolve => {
          resolveDetails.push(() =>
            resolve(
              makeTile(h.build, {
                z: XC_DETAIL_ZOOM,
                x: req.x,
                y: req.y,
                bounds: xcTileBounds(XC_DETAIL_ZOOM, req.x, req.y),
                fill: ({ openCodes }) => openCodes[1]!.fill(encodeXcKm(140))
              })
            )
          );
        });
      }
    );

    /* Box straddling the antimeridian near 180°, span 42° (<= 45°), overlapping all 8 tiles in addrs -> truncated > 6 */
    const [ax, ay] = xy(45, 179);
    const half = 21 * 1024;
    const zoomedBox: Box = [ax - half, ay - half, ax + half, ay + half];

    for (let i = 0; i < 4; i++) {
      h.tiles(DEFAULT_OPTS, t0, zoomedBox, { model: null });
      await vi.advanceTimersByTimeAsync(50);
    }

    /* Overview ready, detail tiles in flight -> approximate: true, rest: loading, bounded to <= 2 concurrent fetches */
    const coarse = h.tiles(DEFAULT_OPTS, t0, zoomedBox, { model: null });
    expect(coarse.state).toBe('ready');
    expect(coarse.state === 'ready' && coarse.rest?.state).toBe('loading');
    const coarseField = valueOf(coarse)!;
    expect(coarseField.approximate).toBe(true);
    expect(resolveDetails.length).toBeGreaterThan(0);
    expect(resolveDetails.length).toBeLessThanOrEqual(2);

    /* Drain all 6 requested detail tiles (in waves of <= 2 concurrent); truncated (>6) stays approximate=true
       with per-point approximateAt=false inside loaded center tiles and true inside unloaded outer tiles */
    while (resolveDetails.length) {
      expect(resolveDetails.length).toBeLessThanOrEqual(2);
      resolveDetails.splice(0).forEach(fn => fn());
      await vi.advanceTimersByTimeAsync(50);
    }
    const detailCalls = fetchXcTile.mock.calls.filter(c => (c[2] as { z: number }).z === XC_DETAIL_ZOOM);
    expect(detailCalls.length).toBe(6);
    /* Verify both sides of antimeridian (tx=31 and tx=0) were requested */
    const xs = new Set(detailCalls.map(c => (c[2] as { x: number }).x));
    expect(xs.has(31) && xs.has(0)).toBe(true);
    const fine = h.tiles(DEFAULT_OPTS, t0, zoomedBox, { model: null });
    expect(fine.state).toBe('ready');
    expect(fine.state === 'ready' && fine.rest).toBeUndefined();
    const fineField = valueOf(fine)!;
    expect(fineField).not.toBe(coarseField);
    expect(fineField.approximate).toBe(true);
    /* Point inside one of the loaded detail tiles uses 140 km detail value and approximateAt === false */
    const firstCall = detailCalls[0]![2] as { x: number; y: number };
    const [w, s, e, n] = xcTileBounds(XC_DETAIL_ZOOM, firstCall.x, firstCall.y);
    expect(xcTileAddr((s + n) / 2, (w + e) / 2)).toBe((firstCall.x << 8) | firstCall.y);
    const loadedPt = xy((s + n) / 2, (w + e) / 2);
    expect(fineField.at(...loadedPt)).toBe(140_000);
    expect(fineField.approximateAt?.(...loadedPt)).toBe(false);
    /* Point inside one of the 2 truncated (unfetched) detail tiles has approximateAt === true */
    const loadedSet = new Set(detailCalls.map(c => ((c[2] as { x: number }).x << 8) | (c[2] as { y: number }).y));
    const missingAddr = addrs.find(addr => !loadedSet.has(addr))!;
    const [mw, ms, me, mn] = xcTileBounds(XC_DETAIL_ZOOM, missingAddr >> 8, missingAddr & 255);
    expect(fineField.approximateAt?.(...xy((ms + mn) / 2, (mw + me) / 2))).toBe(true);
  });

  it('marks frames absent from tile.frames as unavailable and handles 404 no-xc as outside', async () => {
    const h = harness();
    const t0 = Date.parse(h.build.manifest.frames[0]!.validTime);
    const tOut = Date.parse(h.build.manifest.frames[20]!.validTime);
    const wide = boxAround(47, 12, 80);
    const partial = makeTile(h.build, { activeFrames: [0] });
    /* Drop frame 20 from tile.frames to simulate a horizon shorter than the forecast run */
    const trimmed: XcTile = { ...partial, frames: partial.frames.slice(0, 10) };
    fetchXcTile.mockResolvedValueOnce(trimmed);

    const fOut = valueOf(await h.settle(DEFAULT_OPTS, tOut, wide))!;
    expect(fOut.at(...xy(47, 12))).toBeUndefined();
    const tNextDay = Date.parse(h.build.manifest.frames[36]!.validTime);
    const dayOpts = { shape: 'open', window: 'day', polar: 'pg-sport' } as const;
    expect(valueOf(h.tiles(dayOpts, tNextDay, wide, { model: null }))!.at(...xy(47, 12))).toBeUndefined();
    /* Pre-dawn/morning-only horizons (< 12:00 solar) report unavailable even when global activeFrames is non-empty; full-day polar night reports valid (null) */
    const tMorning = Date.parse(h.build.manifest.frames[4]!.validTime);
    const hNight = harness();
    fetchXcTile.mockResolvedValueOnce({
      ...makeTile(hNight.build, { activeFrames: [0, 1, 2, 3, 4, 5] }),
      frames: partial.frames.slice(0, 6)
    });
    expect(valueOf(await hNight.settle(dayOpts, tMorning, wide))!.at(...xy(47, 12))).toBeUndefined();
    const hFull = harness();
    fetchXcTile.mockResolvedValueOnce(makeTile(hFull.build, { activeFrames: [] }));
    expect(valueOf(await hFull.settle(dayOpts, tMorning, wide))!.at(...xy(47, 12))).toBeNull();

    /* 404 no-xc maps to blank('outside') */
    const h2 = harness();
    fetchXcTile.mockRejectedValueOnce(new ApiError(404, 'no-xc', 'model has no xc'));
    expect(await h2.settle(DEFAULT_OPTS, t0, wide)).toEqual({ state: 'blank', why: 'outside' });
  });

  it('handles 404 xc-not-ready as preparing (30 s retry, not hasFailed) and 404 no-xc as outside', async () => {
    const h = harness();
    const t0 = Date.parse(h.build.manifest.frames[0]!.validTime);
    const wide = boxAround(47, 12, 80);
    fetchXcTile.mockRejectedValueOnce(new ApiError(404, 'xc-not-ready', 'preparing'));
    fetchXcTile.mockResolvedValueOnce(makeTile(h.build));

    const prep = await h.settle(DEFAULT_OPTS, t0, wide);
    expect(prep.state).toBe('blank');
    expect(prep.state === 'blank' && prep.preparing).toBe(true);
    expect(hasFailed(prep)).toBe(false);

    /* Does not retry before 30 s */
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchXcTile).toHaveBeenCalledTimes(1);

    /* Retries at 30 s when read again, and succeeds */
    await vi.advanceTimersByTimeAsync(16_000);
    h.tiles(DEFAULT_OPTS, t0, wide, { model: null });
    await vi.advanceTimersByTimeAsync(50);
    const readyAfter = h.tiles(DEFAULT_OPTS, t0, wide, { model: null });
    expect(readyAfter.state).toBe('ready');
    expect(fetchXcTile).toHaveBeenCalledTimes(2);
  });

  it('preserves RAM-cached tiles offline and recovers missing tiles on retry()', async () => {
    const h = harness({ online: false });
    const t0 = Date.parse(h.build.manifest.frames[0]!.validTime);
    const wide = boxAround(47, 12, 80);
    fetchXcTile.mockResolvedValue(makeTile(h.build));

    expect(await h.settle(DEFAULT_OPTS, t0, wide)).toEqual({ state: 'blank', why: 'offline' });
    expect(fetchXcTile).not.toHaveBeenCalled();

    /* Reconnect and retry -> loads tile cleanly */
    h.setOnline(true);
    h.requests.retry();
    h.tiles(DEFAULT_OPTS, t0, wide, { model: null });
    await vi.advanceTimersByTimeAsync(50);
    expect(h.tiles(DEFAULT_OPTS, t0, wide, { model: null }).state).toBe('ready');

    /* Drop back offline -> already-cached tile remains readable */
    h.setOnline(false);
    expect(h.tiles(DEFAULT_OPTS, t0, wide, { model: null }).state).toBe('ready');
  });

  it('evicts hidden entries and WindDataCache leases when PreparationBudget is full', async () => {
    const h = harness({ budgetBytes: 4_000 });
    const t0 = Date.parse(h.build.manifest.frames[0]!.validTime);
    const wide = boxAround(47, 12, 80);
    fetchXcTile.mockResolvedValue(makeTile(h.build, { columns: 32, rows: 32 }));

    expect(await h.settle(DEFAULT_OPTS, t0, wide)).toEqual({ state: 'blank', why: 'failed' });
    expect(h.budget.snapshot()['xc-tiles'] ?? 0).toBe(0);
    expect(h.evictCache).toHaveBeenCalled();
  });

  it('releases leases and clears cached Field references when tiles are evicted', async () => {
    const h = harness();
    const t0 = Date.parse(h.build.manifest.frames[0]!.validTime);
    const wide = boxAround(47, 12, 80);
    fetchXcTile.mockResolvedValue(makeTile(h.build));
    const fBefore = valueOf(await h.settle(DEFAULT_OPTS, t0, wide))!;
    expect(h.budget.snapshot()['xc-tiles']).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(10);
    h.requests.beginDraw();
    h.requests.endDraw();
    h.requests.clearHidden(['xc-overview']);
    expect(h.budget.snapshot()['xc-tiles'] ?? 0).toBe(0);

    const fAfter = valueOf(await h.settle(DEFAULT_OPTS, t0, wide))!;
    expect(fAfter).not.toBe(fBefore);
  });

  it('stays cleanly on coarse overview without retrying on a 64 MiB (2 GiB) budget and recovers detail tiles once memory frees', async () => {
    const MIB = 1024 * 1024;
    const hours = firstHours(100);
    const build = buildOf({ model: 'icon-eu', id: 'eu-100', cycle: CYCLE, hours });
    const h = harness({ builds: [build], budgetBytes: 64 * MIB });
    // Simulate held map/wind memory (26 MiB) leaving 38 MiB free: fits 19.2 MiB overview, leaves ~18.8 MiB (< 20.3 MiB detail).
    const heldMap = h.budget.reserve('wind-cache', 26 * MIB, 'foreground')!;
    const activeFrames = Array.from({ length: 100 }, (_, i) => i);
    const addrs = [(16 << 8) | 11, (17 << 8) | 11];
    const ov = makeTile(build, {
      bounds: [-23.5, 29.5, 62.5, 70.5],
      columns: 180,
      rows: 86,
      activeFrames,
      detailTiles: addrs
    });
    const detailTile = (x: number, y: number) =>
      makeTile(build, {
        z: XC_DETAIL_ZOOM,
        x,
        y,
        bounds: xcTileBounds(XC_DETAIL_ZOOM, x, y),
        columns: 128,
        rows: 128,
        activeFrames,
        fill: ({ openCodes }) => openCodes[1]!.fill(encodeXcKm(140))
      });
    fetchXcTile.mockImplementation((_opts: unknown, _b: unknown, req: { z: number; x: number; y: number }) =>
      Promise.resolve(req.z === 0 ? ov : detailTile(req.x, req.y))
    );

    const t0 = Date.parse(build.manifest.frames[0]!.validTime);
    const zoomed = boxAround(47, 10, 12);
    const settled = await h.settle(DEFAULT_OPTS, t0, zoomed);
    expect(settled.state).toBe('ready');
    expect(hasFailed(settled)).toBe(false);
    expect(valueOf(settled)!.approximate).toBe(true);
    expect(valueOf(settled)!.at(...xy(47, 10))).toBeCloseTo(60_000, -2);

    const callsAfterSettle = fetchXcTile.mock.calls.length;
    // Advance past RequestCache's 2s -> 5s -> 15s -> 30s -> 60s retry schedule; zero retry fetches should occur.
    for (const ms of [2_500, 6_000, 16_000, 31_000, 65_000]) {
      await vi.advanceTimersByTimeAsync(ms);
      const reading = h.tiles(DEFAULT_OPTS, t0, zoomed, { model: null });
      expect(reading.state).toBe('ready');
      expect(hasFailed(reading)).toBe(false);
    }
    expect(fetchXcTile.mock.calls.length).toBe(callsAfterSettle);

    // Once held memory frees up (44.8 MiB free >= 2 × 20.3 MiB detail), cached nulls clear and detail tiles recover cleanly.
    heldMap.release();
    const recovered = await h.settle(DEFAULT_OPTS, t0, zoomed);
    expect(recovered.state).toBe('ready');
    expect(hasFailed(recovered)).toBe(false);
    expect(valueOf(recovered)!.approximate).toBe(false);
    expect(valueOf(recovered)!.at(...xy(47, 10))).toBeCloseTo(140_000, -2);
  });
});

it('matches Preview on the encoded 4-cell night/hazard fixture and 3-hour cadence', async () => {
  const dayUtc = Date.UTC(2026, 11, 27, 0, 0, 0);
  const wide = boxAround(47, 5, 80);
  for (const step of [1, 3]) {
    const build = buildOf({ model: 'gfs', id: `sun-${step}`, cycle: dayUtc, hours: [2, 12 - step, 12, 12 + step] });
    const h = harness({ builds: [build] });
    const raw = makeTile(build, { bounds: [-5, 42, 15, 52], columns: 2, rows: 2, activeFrames: [0, 1, 2, 3] });
    raw.openCodes.forEach(a => a.fill(0));
    raw.closedCodes.forEach(a => a.fill(0));
    raw.frameFlags.fill(XC_FRAME_DAYLIGHT | XC_FRAME_HAZARD, 0, 4);
    for (const i of [4, 5, 9, 7, 11, 15]) raw.frameFlags[i]! |= XC_FRAME_HAZARD;
    raw.frameFlags[10]! |= XC_FRAME_UNAVAILABLE;
    fetchXcTile.mockResolvedValueOnce(await decodeXcTile(deflateRawSync(encodeXcTile(raw))));
    const night = valueOf(await h.settle(DEFAULT_OPTS, dayUtc + 2 * HOUR, wide))!;
    const noon = valueOf(await h.settle(DEFAULT_OPTS, dayUtc + 12 * HOUR, wide))!;
    const day = valueOf(await h.settle({ ...DEFAULT_OPTS, window: 'day' }, dayUtc + 12 * HOUR, wide))!;
    const [hx, hy] = xy(45, 10);
    expect([
      night.at(hx, hy),
      night.hazardAt?.(hx, hy),
      noon.hazardAt?.(hx, hy),
      noon.hazardAt?.(hx + WORLD, hy)
    ]).toEqual([null, false, true, true]);
    expect([
      day.at(...xy(50, 0)),
      day.hazardAt?.(...xy(50, 0)),
      day.hazardAt?.(...xy(50, 10)),
      day.at(...xy(45, 0))
    ]).toEqual([null, step === 3, true, undefined]);
    expect(fetchXcTile).toHaveBeenCalledTimes(step === 1 ? 1 : 2);
  }
});
