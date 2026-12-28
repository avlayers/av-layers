import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  decodeXcTile,
  encodeXcBearing,
  encodeXcKm,
  encodeXcTile,
  XC_CELL_COVERED,
  XC_CELL_LAND,
  XC_FRAME_DAYLIGHT,
  XC_FRAME_HAZARD,
  XC_FRAME_UNAVAILABLE,
  XC_POLARS,
  type XcTile
} from '@av/contracts/xc-file';
import * as solar from '@av/solar';
import type { PinnedBuild } from './client-types.ts';
import { prepareXcTile, sampleXc, solarDayIndices, xcDay, xcDaySpanKey, xcTileBytes } from './xc-sample.ts';

function buildFor(times: readonly string[], id = 'xc-sample-1'): PinnedBuild {
  return {
    manifest: {
      model: 'icon-eu',
      buildId: id,
      expiresAt: '2099-12-29T00:00:00.000Z',
      frames: times.map((validTime, i) => ({ id: `f${String(i + 1).padStart(3, '0')}`, validTime }))
    },
    expiresAtMs: Date.parse('2099-12-29T00:00:00.000Z')
  } as unknown as PinnedBuild;
}

async function roundTripTile(tile: XcTile): Promise<XcTile> {
  return decodeXcTile(deflateRawSync(encodeXcTile(tile)));
}

describe('@av/client/xc-sample', () => {
  it('clears stale night DAYLIGHT|HAZARD once per decode and enforces Day-peak sustained hazard and missingness rules on the 4-cell fixture', async () => {
    const build = buildFor([
      '2026-12-27T02:00:00.000Z', // f001: night in Europe
      '2026-12-27T11:00:00.000Z', // f002: midday
      '2026-12-27T12:00:00.000Z', // f003: midday
      '2026-12-27T13:00:00.000Z'  // f004: midday
    ]);
    const cellFlags = new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND);
    // 4 frames x 4 cells (bounds [-5, 42, 15, 52], 2x2):
    // - f001 (02:00Z): leaked DAYLIGHT|HAZARD on all 4 cells
    // - Cell 0 (52N, -5E -> sample 50N, 0E): 1 hazard (11Z) + 2 valid 0 km -> Day peak valid 0
    // - Cell 1 (52N, 15E -> sample 50N, 10E): 2 hazards (11Z, 12Z) + 1 valid 0 km -> Day peak hazard
    // - Cell 2 (42N, -5E -> sample 45N, 0E): 1 unavailable (12Z) + 2 valid 0 km -> Day peak unavailable
    // - Cell 3 (42N, 15E -> sample 45N, 10E): daytime hazard on all midday frames
    const frameFlags = new Uint8Array(16).fill(XC_FRAME_DAYLIGHT);
    frameFlags.fill(XC_FRAME_DAYLIGHT | XC_FRAME_HAZARD, 0, 4);
    frameFlags[4 + 0] |= XC_FRAME_HAZARD;
    frameFlags[4 + 1] |= XC_FRAME_HAZARD;
    frameFlags[8 + 1] |= XC_FRAME_HAZARD;
    frameFlags[8 + 2] |= XC_FRAME_UNAVAILABLE;
    frameFlags[4 + 3] |= XC_FRAME_HAZARD;
    frameFlags[8 + 3] |= XC_FRAME_HAZARD;
    frameFlags[12 + 3] |= XC_FRAME_HAZARD;
    const z4 = () => XC_POLARS.map(() => new Uint8Array(16));

    const decoded = await roundTripTile({
      model: 'icon-eu',
      buildId: build.manifest.buildId,
      z: 0,
      x: 0,
      y: 0,
      bounds: [-5, 42, 15, 52],
      columns: 2,
      rows: 2,
      frames: ['f001', 'f002', 'f003', 'f004'],
      activeFrames: [0, 1, 2, 3],
      polars: XC_POLARS,
      cellFlags,
      frameFlags,
      openCodes: z4(),
      closedCodes: z4()
    });

    const solarSpy = vi.spyOn(solar, 'solarPosition');
    try {
      const prep = prepareXcTile(decoded, build);
      // In-place cleanup with no extra tile copy: stale night DAYLIGHT bits were cleared.
      expect(prep.tile).toBe(decoded);
      expect(Array.from(decoded.frameFlags.subarray(0, 4)).every(f => (f & XC_FRAME_DAYLIGHT) === 0)).toBe(true);
      const prepareSolarCalls = solarSpy.mock.calls.length;
      expect(prepareSolarCalls).toBeGreaterThan(0);

      // Zero per-pixel solarPosition calls during sampling.
      const nightSample = sampleXc(prep, 45, 10, prep.byFrame.get('f001'), 'open', 1, true);
      expect(nightSample).toMatchObject({ status: 'valid', km: 0, night: true, bearingDeg: null, peakMs: null });

      // Actual daytime hazard in Hour mode.
      expect(sampleXc(prep, 45, 10, prep.byFrame.get('f003'), 'open', 1, false)).toMatchObject({
        status: 'hazard',
        km: 0,
        night: false
      });

      // Day peak over UTC day [00Z, 24Z).
      const day = xcDay(prep, Date.parse('2026-12-27T00:00:00.000Z'), Date.parse('2026-12-28T00:00:00.000Z'));
      expect(sampleXc(prep, 50, 0, day, 'open', 1, false)).toMatchObject({ status: 'valid', km: 0, night: false });
      expect(sampleXc(prep, 50, 10, day, 'open', 1, false)).toMatchObject({ status: 'hazard', km: 0 });
      expect(sampleXc(prep, 45, 0, day, 'open', 1, false)).toMatchObject({ status: 'unavailable', km: 0 });
      expect(sampleXc(prep, 45, 10, day, 'open', 1, false)).toMatchObject({ status: 'hazard', km: 0 });
      expect(solarSpy.mock.calls.length).toBe(prepareSolarCalls);
    } finally {
      solarSpy.mockRestore();
    }
  });

  it('flags a single hazardous frame in a short day, at 3-hour cadence, and across a mixed 1h-night/3h-day global overview', async () => {
    // 1) Short day (2 daylight frames: 11Z hazard + 12Z valid 0)
    const shortBuild = buildFor(['2026-12-27T11:00:00.000Z', '2026-12-27T12:00:00.000Z'], 'short');
    const shortFlags = new Uint8Array(8).fill(XC_FRAME_DAYLIGHT);
    shortFlags[0] |= XC_FRAME_HAZARD;
    const shortTile = await roundTripTile({
      model: 'icon-eu', buildId: 'short', z: 0, x: 0, y: 0, bounds: [-5, 42, 15, 52],
      columns: 2, rows: 2, frames: ['f001', 'f002'], activeFrames: [0, 1], polars: XC_POLARS,
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: shortFlags,
      openCodes: XC_POLARS.map(() => new Uint8Array(8)),
      closedCodes: XC_POLARS.map(() => new Uint8Array(8))
    });
    const shortPrep = prepareXcTile(shortTile, shortBuild);
    const shortDay = xcDay(shortPrep, Date.parse('2026-12-27T00:00:00.000Z'), Date.parse('2026-12-28T00:00:00.000Z'));
    expect(sampleXc(shortPrep, 50, 0, shortDay, 'open', 1, false).status).toBe('hazard');

    // 2) 3-hour cadence (09Z hazard, 12Z valid 0, 15Z valid 0) AND mixed with 1h-spaced night frames (01Z, 02Z)
    const mixedBuild = buildFor([
      '2026-12-27T01:00:00.000Z',
      '2026-12-27T02:00:00.000Z',
      '2026-12-27T09:00:00.000Z',
      '2026-12-27T12:00:00.000Z',
      '2026-12-27T15:00:00.000Z'
    ], 'mixed-3h');
    const mixedFlags = new Uint8Array(20);
    // 01Z & 02Z dark in Europe; 09Z hazard, 12Z & 15Z valid 0 km
    mixedFlags.fill(XC_FRAME_DAYLIGHT, 8, 20);
    mixedFlags[8 + 0] |= XC_FRAME_HAZARD;
    const mixedTile = await roundTripTile({
      model: 'gfs', buildId: 'mixed-3h', z: 0, x: 0, y: 0, bounds: [-5, 42, 15, 52],
      columns: 2, rows: 2, frames: ['f001', 'f002', 'f003', 'f004', 'f005'], activeFrames: [0, 1, 2, 3, 4], polars: XC_POLARS,
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: mixedFlags,
      openCodes: XC_POLARS.map(() => new Uint8Array(20)),
      closedCodes: XC_POLARS.map(() => new Uint8Array(20))
    });
    const mixedPrep = prepareXcTile(mixedTile, mixedBuild);
    const mixedDay = xcDay(mixedPrep, Date.parse('2026-12-27T00:00:00.000Z'), Date.parse('2026-12-28T00:00:00.000Z'));
    expect(sampleXc(mixedPrep, 50, 0, mixedDay, 'open', 1, false).status).toBe('hazard');
  });

  it('picks valid Day peaks >= 10 km with peak time and bearing across shapes and polars, handles night-only tiles, missing frames, water, outside, and wrapped longitudes', async () => {
    const build = buildFor([
      '2026-12-27T01:00:00.000Z', // f001: inactive in tile
      '2026-12-27T11:00:00.000Z', // f002: hazard
      '2026-12-27T13:00:00.000Z', // f003: valid peak >= 10 km
      '2026-12-27T15:00:00.000Z'  // f004: omitted from tile.frames (missing horizon)
    ], 'peaks');

    const cellFlags = new Uint8Array([
      XC_CELL_COVERED | XC_CELL_LAND,
      XC_CELL_COVERED, // water
      XC_CELL_COVERED | XC_CELL_LAND,
      0 // uncovered
    ]);
    const frameFlags = new Uint8Array(8).fill(XC_FRAME_DAYLIGHT);
    frameFlags[0] |= XC_FRAME_HAZARD; // f002 cell 0 hazard

    const openKmByPolar = [40, 80, 110, 180] as const;
    const closedKmByPolar = [25, 55, 75, 130] as const;
    const bearingByPolar = [45, 135, 225, 315] as const;

    const tile = await roundTripTile({
      model: 'gfs',
      buildId: 'peaks',
      z: 0,
      x: 0,
      y: 0,
      bounds: [165, -26, -165, -10], // crosses antimeridian
      columns: 2,
      rows: 2,
      frames: ['f001', 'f002', 'f003'],
      activeFrames: [1, 2],
      polars: XC_POLARS,
      cellFlags,
      frameFlags,
      openCodes: openKmByPolar.map(km => {
        const a = new Uint8Array(8);
        a.fill(encodeXcKm(km), 4, 8);
        return a;
      }),
      closedCodes: closedKmByPolar.map(km => {
        const a = new Uint8Array(8);
        a.fill(encodeXcKm(km), 4, 8);
        return a;
      }),
      dirCodes: bearingByPolar.map(deg => {
        const a = new Uint8Array(8);
        a.fill(encodeXcBearing(deg), 4, 8);
        return a;
      })
    });

    const prep = prepareXcTile(tile, build);
    expect(prep.bytes).toBe(xcTileBytes(tile));
    expect(prep.byFrame.get('f001')).toBe(-1); // known inactive
    expect(prep.byFrame.get('f004')).toBeUndefined(); // missing from tile

    // Known inactive frame -> valid 0 night; missing frame -> unavailable; missing day window -> unavailable
    expect(sampleXc(prep, -10, 165, prep.byFrame.get('f001'), 'open', 1, true)).toMatchObject({ status: 'valid', km: 0, night: true });
    expect(sampleXc(prep, -10, 165, prep.byFrame.get('f004'), 'open', 1, true).status).toBe('unavailable');
    expect(sampleXc(prep, -10, 165, undefined, 'open', 1, true).status).toBe('unavailable');
    expect(sampleXc(prep, -10, 165, prep.byFrame.get('f003'), 'open', -1, true).status).toBe('unavailable');

    // Water, uncovered, and out-of-bounds
    expect(sampleXc(prep, -10, -165, prep.byFrame.get('f003'), 'open', 1, false).status).toBe('water');
    expect(sampleXc(prep, -26, -165, prep.byFrame.get('f003'), 'open', 1, false).status).toBe('outside');
    expect(sampleXc(prep, 10, 0, prep.byFrame.get('f003'), 'open', 1, false).status).toBe('outside');

    // All 4 polars and both shapes in Day mode, plus wrapped longitudes (165 === -195 === 525)
    const day = xcDay(prep, Date.parse('2026-12-27T00:00:00.000Z'), Date.parse('2026-12-28T00:00:00.000Z'));
    const peakMs = Date.parse('2026-12-27T13:00:00.000Z');
    for (let p = 0; p < XC_POLARS.length; p++) {
      expect(sampleXc(prep, -10, 165, day, 'open', p, true)).toMatchObject({
        status: 'valid',
        km: openKmByPolar[p],
        bearingDeg: bearingByPolar[p],
        peakMs
      });
      expect(sampleXc(prep, -10, -195, day, 'triangle', p, true)).toMatchObject({
        status: 'valid',
        km: closedKmByPolar[p],
        bearingDeg: bearingByPolar[p],
        peakMs
      });
    }

    // Antimeridian west-edge tile [-180, -26, -168.75, -10] sampled at lon = +180 maps to west column 0 (120 km), not east column 1 (20 km)
    const westEdge = await roundTripTile({
      model: 'gfs', buildId: 'peaks', z: 5, x: 0, y: 17, bounds: [-180, -26, -168.75, -10],
      columns: 2, rows: 2, frames: ['f003'], activeFrames: [0], polars: XC_POLARS,
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: new Uint8Array(4).fill(XC_FRAME_DAYLIGHT),
      openCodes: XC_POLARS.map(() => Uint8Array.from([120, 20, 120, 20], encodeXcKm)),
      closedCodes: XC_POLARS.map(() => Uint8Array.from([120, 20, 120, 20], encodeXcKm))
    });
    const westPrep = prepareXcTile(westEdge, build);
    expect(sampleXc(westPrep, -18, 180, westPrep.byFrame.get('f003'), 'open', 1, false)).toMatchObject({ status: 'valid', km: 120 });
    expect(sampleXc(westPrep, -18, -180, westPrep.byFrame.get('f003'), 'open', 1, false)).toMatchObject({ status: 'valid', km: 120 });

    // Night-only tile (activeFrames: [])
    const nightOnly = await roundTripTile({
      model: 'gfs', buildId: 'peaks', z: 0, x: 0, y: 0, bounds: [-5, 42, 15, 52],
      columns: 2, rows: 2, frames: ['f001', 'f002', 'f003'], activeFrames: [], polars: XC_POLARS,
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: new Uint8Array(0),
      openCodes: XC_POLARS.map(() => new Uint8Array(0)),
      closedCodes: XC_POLARS.map(() => new Uint8Array(0))
    });
    const nightPrep = prepareXcTile(nightOnly, build);
    const nightDay = xcDay(nightPrep, Date.parse('2026-12-27T00:00:00.000Z'), Date.parse('2026-12-28T00:00:00.000Z'));
    expect(sampleXc(nightPrep, 47, 5, nightPrep.byFrame.get('f002'), 'open', 1, true)).toMatchObject({ status: 'valid', km: 0, night: true });
    expect(sampleXc(nightPrep, 47, 5, nightDay, 'open', 1, true)).toMatchObject({ status: 'valid', km: 0, night: true });
  });

  it('invalidates xcDaySpanKey on every visible 15° 03:00 solar rollover (global, regional, and antimeridian) and guards truncated morning runs in solarDayIndices', async () => {
    // 1) Global [-180, 180] view crosses a 15° zone rollover every single hour — key must change on every hour!
    const globalKeys = new Set<string>();
    const tBase = Date.parse('2026-07-15T00:30:00.000Z');
    for (let h = 0; h < 24; h++) {
      globalKeys.add(xcDaySpanKey(-180, 180, tBase + h * 3_600_000));
    }
    expect(globalKeys.size).toBe(24);

    // 2) North America view [-135, -60] spans zones -9..-4:
    // At 08:30Z -> 09:30Z -> 10:30Z -> 11:30Z -> 12:30Z:
    // -60° (-4h) rolled over at 07:00Z; -75° (-5h) at 08:00Z; -90° (-6h) at 09:00Z; -105° (-7h) at 10:00Z; -120° (-8h) at 11:00Z; -135° (-9h) at 12:00Z.
    // Even though endpoints -135° and -60° stay constant between 08:30Z and 11:30Z, interior rollovers at 09:00Z, 10:00Z, and 11:00Z change the key!
    const k0830 = xcDaySpanKey(-135, -60, Date.parse('2026-07-15T08:30:00.000Z'));
    const k0930 = xcDaySpanKey(-135, -60, Date.parse('2026-07-15T09:30:00.000Z'));
    const k1030 = xcDaySpanKey(-135, -60, Date.parse('2026-07-15T10:30:00.000Z'));
    const k1130 = xcDaySpanKey(-135, -60, Date.parse('2026-07-15T11:30:00.000Z'));
    const k1330 = xcDaySpanKey(-135, -60, Date.parse('2026-07-15T13:30:00.000Z'));
    const k1430 = xcDaySpanKey(-135, -60, Date.parse('2026-07-15T14:30:00.000Z'));
    expect(new Set([k0830, k0930, k1030, k1130, k1330]).size).toBe(5);
    // Once all visible zones (-135..-60) have rolled over (after 12:00Z until next day 07:00Z), key stays cached!
    expect(k1430).toBe(k1330);

    // 3) Antimeridian span [170, 195] (or wrapped [170, -165]) detects ±180° rollover at 15:00Z
    expect(xcDaySpanKey(170, 195, Date.parse('2026-07-15T14:30:00.000Z')))
      .not.toBe(xcDaySpanKey(170, 195, Date.parse('2026-07-15T15:30:00.000Z')));
    expect(xcDaySpanKey(170, -165, Date.parse('2026-07-15T15:30:00.000Z')))
      .toBe(xcDaySpanKey(170, 195, Date.parse('2026-07-15T15:30:00.000Z')));

    // 4) solarDayIndices returns active frames when afternoon [noonMs, endMs) is covered, and undefined on a truncated morning-only horizon
    const truncBuild = buildFor(['2026-07-15T06:00:00.000Z', '2026-07-15T09:00:00.000Z', '2026-07-15T14:00:00.000Z', '2026-07-16T08:00:00.000Z'], 'trunc');
    const truncTile = await roundTripTile({
      model: 'icon-eu', buildId: 'trunc', z: 0, x: 0, y: 0, bounds: [-5, 42, 15, 52],
      columns: 2, rows: 2, frames: ['f001', 'f002', 'f003', 'f004'], activeFrames: [0, 1, 2, 3], polars: XC_POLARS,
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: new Uint8Array(16).fill(XC_FRAME_DAYLIGHT),
      openCodes: XC_POLARS.map(() => new Uint8Array(16)),
      closedCodes: XC_POLARS.map(() => new Uint8Array(16))
    });
    const truncPrep = prepareXcTile(truncTile, truncBuild);
    expect(solarDayIndices(truncPrep, 10, Date.parse('2026-07-15T12:00:00.000Z'))?.active).toEqual([0, 1, 2]);
    // Next day only has 08:00Z (no frame >= solar noon) -> undefined ('unavailable')
    expect(solarDayIndices(truncPrep, 10, Date.parse('2026-07-16T08:00:00.000Z'))).toBeUndefined();
  });
});
