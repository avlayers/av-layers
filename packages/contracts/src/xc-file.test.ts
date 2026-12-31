import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  decodeXcBearing, decodeXcKm, decodeXcTile, encodeXcBearing, encodeXcFile, encodeXcKm, encodeXcTile, parseXcFile,
  XC_CELL_COVERED, XC_CELL_LAND, XC_DETAIL_ZOOM, XC_FRAME_DAYLIGHT,
  XC_FRAME_HAZARD, XC_FRAME_UNAVAILABLE, XC_OVERVIEW_ZOOM, XC_POLARS, XC_TILE_BYTES, XC_TILE_RAW_BYTES,
  xcFileKey, xcTileAddr, xcTileBounds, type XcTile
} from './xc-file.ts';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('xc-file binary contract', () => {
  it('roundtrips piecewise uint8 km and per-wing bearing encodings', () => {
    expect(encodeXcKm(0)).toBe(0);
    expect(decodeXcKm(encodeXcKm(47))).toBe(47);
    expect(decodeXcKm(encodeXcKm(160))).toBe(160);
    expect(decodeXcKm(encodeXcKm(240))).toBe(240);
    expect(decodeXcKm(encodeXcKm(540))).toBe(540);
    expect(decodeXcKm(encodeXcKm(900))).toBe(540);
    expect(encodeXcBearing(-1)).toBe(0);
    expect(decodeXcBearing(0)).toBeNull();
    expect(decodeXcBearing(encodeXcBearing(22.5))).toBe(22.5);
    expect(decodeXcBearing(encodeXcBearing(315))).toBe(315);
  });

  it('encodes and decodes a 4-polar XC file with overview + detail tiles, unavailable flags, and per-wing dirCodes', async () => {
    const columns = 8, rows = 6, cells = columns * rows;
    const frames = ['f000', 'f001', 'f002', 'f003'];
    const activeFrames = [1, 2];
    const slots = activeFrames.length * cells;
    const cellFlags = new Uint8Array(cells).fill(XC_CELL_COVERED | XC_CELL_LAND);
    cellFlags[0] = 0; // uncovered sea corner
    const frameFlags = new Uint8Array(slots).fill(XC_FRAME_DAYLIGHT);
    frameFlags[3] = XC_FRAME_DAYLIGHT | XC_FRAME_HAZARD;
    frameFlags[4] = XC_FRAME_DAYLIGHT | XC_FRAME_UNAVAILABLE;

    const openCodes = XC_POLARS.map((_, p) => Uint8Array.from({ length: slots }, (_, i) => encodeXcKm(60 + p * 25 + (i % 17))));
    // Simulate a wind-blowout cliff: pg-club gets 0 km closed triangle while hang-glider gets 176 km!
    const closedCodes = XC_POLARS.map((id, p) => Uint8Array.from({ length: slots }, (_, i) =>
      id === 'pg-club' ? 0 : encodeXcKm(80 + p * 32 + (i % 11))
    ));
    const dirCodes = XC_POLARS.map(id => new Uint8Array(slots).fill(encodeXcBearing(id === 'hang-glider' ? 315 : 22.5)));

    const ovRaw = encodeXcTile({
      model: 'gfs', buildId: '20261227T060000Z-test', z: XC_OVERVIEW_ZOOM, x: 0, y: 0,
      bounds: [-180, -55, 180, 65], columns, rows, frames, activeFrames, polars: XC_POLARS,
      detailTiles: [(16 << 8) | 11], cellFlags, frameFlags, openCodes, closedCodes, dirCodes
    } satisfies XcTile);
    const detRaw = encodeXcTile({
      model: 'gfs', buildId: '20261227T060000Z-test', z: XC_DETAIL_ZOOM, x: 16, y: 11,
      bounds: xcTileBounds(XC_DETAIL_ZOOM, 16, 11), columns, rows, frames, activeFrames, polars: XC_POLARS,
      cellFlags, frameFlags, openCodes, closedCodes, dirCodes
    } satisfies XcTile);

    const ovStored = deflateRawSync(ovRaw, { level: 6 });
    const detStored = deflateRawSync(detRaw, { level: 6 });
    const file = encodeXcFile(
      { model: 'gfs', buildId: '20261227T060000Z-test', frames, polars: XC_POLARS },
      [
        { z: XC_OVERVIEW_ZOOM, x: 0, y: 0, bytes: ovStored, sha256: sha(ovStored) },
        { z: XC_DETAIL_ZOOM, x: 16, y: 11, bytes: detStored, sha256: sha(detStored) }
      ]
    );

    expect(xcFileKey('gfs', '20261227T060000Z-test')).toBe('xc/v1/gfs/20261227T060000Z-test.bin');
    const index = parseXcFile(file);
    expect(index.header.polars).toEqual(XC_POLARS);
    expect(index.tile(0, 0, 0)).toBeDefined();
    expect(index.tile(5, 16, 11)).toBeDefined();
    expect(index.tile(5, 1, 1)).toBeUndefined();

    const row = index.tile(0, 0, 0)!;
    const decoded = await decodeXcTile(file.subarray(row.offset, row.offset + row.bytes));
    expect(decoded.detailTiles).toEqual([(16 << 8) | 11]);
    expect([...decoded.openCodes[0]!]).toEqual([...openCodes[0]!]);
    expect([...decoded.openCodes[3]!]).toEqual([...openCodes[3]!]);
    expect([...decoded.closedCodes[0]!]).toEqual([...closedCodes[0]!]);
    expect([...decoded.closedCodes[3]!]).toEqual([...closedCodes[3]!]);
    expect(decoded.dirCodes).toEqual(dirCodes);
    const admit = vi.fn();
    for (const bad of [ovRaw.subarray(0, 3), ovRaw.subarray(0, 5), Uint8Array.of(255,255,255,255)])
      await expect(decodeXcTile(deflateRawSync(bad), admit)).rejects.toThrow();
    expect(admit).not.toHaveBeenCalled();
    for (const bad of [ovRaw.subarray(0, -1), new Uint8Array([...ovRaw, 0])])
      await expect(decodeXcTile(deflateRawSync(bad), admit)).rejects.toThrow('Invalid XC tile');
    expect(admit).toHaveBeenCalledTimes(2);
    const legacy = { ...decoded, dirCodes: undefined };
    expect(await decodeXcTile(deflateRawSync(encodeXcTile(legacy)))).toEqual(legacy);
    expect(xcTileAddr(46.41, 8.13, XC_DETAIL_ZOOM)).toBe((16 << 8) | 11);
  });

  it('owns only the XC directory copied from an offset view', () => {
    const bytes = Uint8Array.of(1, 2), sha256 = sha(bytes);
    const file = encodeXcFile({ model: 'gfs', buildId: 'build', frames: ['f0'], polars: XC_POLARS }, [
      { z: 5, x: 16, y: 11, bytes, sha256 }
    ]);
    for (const buffer of [new Uint8Array(file.length + 17), Buffer.alloc(file.length + 17)]) {
      const input = buffer.subarray(17);
      input.set(file);
      const index = parseXcFile(input);
      input.fill(0);
      expect(index.bytes).toBe(44);
      expect(index.tile(5, 16, 11)).toEqual({ z: 5, x: 16, y: 11, offset: file.length - 2, bytes: 2, sha256 });
    }
  });

  it('preserves AXC1 bytes and validates the whole directory before lookup', () => {
    const overview = Uint8Array.of(1, 2), detail = Uint8Array.of(3);
    const header = { model: 'gfs', buildId: 'build', frames: ['f0', 'f1'], polars: XC_POLARS };
    const low = { z: 0, x: 0, y: 0, bytes: overview, sha256: sha(overview) };
    const high = { z: 5, x: 16, y: 11, bytes: detail, sha256: sha(detail) };
    const file = encodeXcFile(header, [low, high]);
    expect(sha(file)).toBe('474af4dc7fe407f86b330192a1e8be781a38a40e1f00f289788623b32b4c2e1c');
    const end = file.length - 3;
    expect(() => parseXcFile(new Uint8Array(16))).toThrow('Not an XC file');
    expect(() => parseXcFile(file.subarray(0, end - 1))).toThrow('cut short');
    for (const [field, value] of [[4, end], [8, 0], [8, 2 * 1024 * 1024 + 1]] as const) {
      const bad = file.slice();
      new DataView(bad.buffer).setUint32(end - 44 + field, value, true);
      expect(() => parseXcFile(bad)).toThrow('Invalid XC file index');
    }
    const index = parseXcFile(encodeXcFile(header, [high, low, { ...high, bytes: overview, sha256: low.sha256 }]));
    expect(index.tile(5, 16, 11)?.sha256).toBe(high.sha256);
    expect(index.tile(0, 0, 0)?.sha256).toBe(low.sha256);
    expect(index.tile(5, 16, 12)).toBeUndefined();
  });

  it('roundtrips full 4-polar summer-solstice overview and detail tiles past 100 active frames while rejecting tiles over XC_TILE_RAW_BYTES', async () => {
    const OLD_CAP_BYTES = 16 * 1024 * 1024;
    const makeFullTile = (opts: {
      model: string;
      z: number;
      x: number;
      y: number;
      bounds: readonly [number, number, number, number];
      columns: number;
      rows: number;
      activeCount: number;
      detailTiles?: readonly number[];
    }): XcTile => {
      const { model, z, x, y, bounds, columns, rows, activeCount, detailTiles } = opts;
      const cells = columns * rows, slots = activeCount * cells;
      const frames = Array.from({ length: activeCount }, (_, i) => `f${String(i + 1).padStart(3, '0')}`);
      const activeFrames = Array.from({ length: activeCount }, (_, i) => i);
      const cellFlags = new Uint8Array(cells).fill(XC_CELL_COVERED | XC_CELL_LAND);
      const frameFlags = new Uint8Array(slots).fill(XC_FRAME_DAYLIGHT);
      const openCodes = XC_POLARS.map(() => new Uint8Array(slots));
      const closedCodes = XC_POLARS.map(() => new Uint8Array(slots));
      const dirCodes = XC_POLARS.map(() => new Uint8Array(slots));
      // Spot-populate first, middle, and final frames across all 4 polars to verify delta roundtrip without slowing deflate.
      const marks = [0, (activeCount >> 1) * cells + (cells >> 1), slots - 1];
      for (const [p, id] of XC_POLARS.entries()) {
        for (const [k, idx] of marks.entries()) {
          openCodes[p]![idx] = encodeXcKm(60 + p * 30 + k * 15);
          closedCodes[p]![idx] = encodeXcKm(40 + p * 25 + k * 10);
          dirCodes[p]![idx] = encodeXcBearing(id === 'hang-glider' ? 315 : 45 + k * 90);
        }
      }
      return {
        model,
        buildId: '20260621T060000Z-00000000-0000-0000-0000-000000000001',
        z, x, y,
        bounds: [...bounds],
        columns, rows, frames, activeFrames,
        polars: XC_POLARS,
        ...(detailTiles ? { detailTiles } : {}),
        cellFlags, frameFlags, openCodes, closedCodes, dirCodes
      };
    };

    // ICON-EU 0/0/0 overview (180x86, 100 active frames) and 5/x/y detail (128x128, 120 active frames) both exceed the legacy 16 MiB cap.
    const iconOverview = makeFullTile({
      model: 'icon-eu', z: XC_OVERVIEW_ZOOM, x: 0, y: 0,
      bounds: [-23.5, 29.5, 62.5, 70.5], columns: 180, rows: 86, activeCount: 100,
      detailTiles: Array.from({ length: 63 }, (_, i) => ((14 + (i % 9)) << 8) | (7 + Math.floor(i / 9)))
    });
    const ovRaw = encodeXcTile(iconOverview);
    expect(ovRaw.byteLength).toBeGreaterThan(OLD_CAP_BYTES);
    expect(ovRaw.byteLength).toBeLessThan(XC_TILE_RAW_BYTES * 0.7);
    const ovDecoded = await decodeXcTile(deflateRawSync(ovRaw, { level: 1 }));
    expect(ovDecoded.activeFrames).toHaveLength(100);
    expect(ovDecoded.detailTiles).toHaveLength(63);
    expect(ovDecoded.openCodes[3]![ovDecoded.frameFlags.length - 1]).toBe(iconOverview.openCodes[3]![iconOverview.frameFlags.length - 1]);
    expect(ovDecoded.dirCodes![3]![0]).toBe(iconOverview.dirCodes![3]![0]);

    const iconDetail = makeFullTile({
      model: 'icon-eu', z: XC_DETAIL_ZOOM, x: 16, y: 11,
      bounds: xcTileBounds(XC_DETAIL_ZOOM, 16, 11), columns: 128, rows: 128, activeCount: 120
    });
    const detRaw = encodeXcTile(iconDetail);
    expect(detRaw.byteLength).toBeGreaterThan(OLD_CAP_BYTES);
    expect(detRaw.byteLength).toBeLessThan(XC_TILE_RAW_BYTES * 0.8);
    const compressed = deflateRawSync(detRaw, { level: 1 });
    const bodyBytes = detRaw.length - 4 - new DataView(detRaw.buffer).getUint32(0, true);
    const admit = vi.fn();
    const detDecoded = await decodeXcTile(compressed, admit);
    expect(admit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ columns: 128, rows: 128 }), bodyBytes);
    expect(detDecoded.cellFlags.buffer.byteLength).toBe(bodyBytes);
    expect(detDecoded.dirCodes![3]!.buffer).toBe(detDecoded.cellFlags.buffer);
    expect(sha(encodeXcTile(detDecoded))).toBe(sha(detRaw));
    const abort = new AbortController();
    await expect(decodeXcTile(compressed, () => abort.abort(), abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const late = new AbortController();
    await expect(decodeXcTile(compressed, () => queueMicrotask(() => late.abort()), late.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(decodeXcTile(new Uint8Array(XC_TILE_BYTES + 1))).rejects.toThrow('exceeds its budget');
    expect(detDecoded.activeFrames).toHaveLength(120);
    expect(detDecoded.closedCodes[0]![detDecoded.frameFlags.length - 1]).toBe(iconDetail.closedCodes[0]![iconDetail.frameFlags.length - 1]);
    expect(detDecoded.dirCodes![0]![detDecoded.frameFlags.length - 1]).toBe(iconDetail.dirCodes![0]![iconDetail.frameFlags.length - 1]);

    // Oversized tile past XC_TILE_RAW_BYTES (128x128 x 158 active frames = ~33.67 MB > 32 MiB) is still rejected on encode and decode.
    const oversized = makeFullTile({
      model: 'icon-eu', z: XC_DETAIL_ZOOM, x: 16, y: 11,
      bounds: xcTileBounds(XC_DETAIL_ZOOM, 16, 11), columns: 128, rows: 128, activeCount: 158
    });
    expect(() => encodeXcTile(oversized)).toThrow('XC tile exceeds its budget');
    const prefix = detRaw.slice(0, detRaw.length - bodyBytes);
    const json = new TextDecoder().decode(prefix.subarray(4)).replace('"columns":128', '"columns":256');
    prefix.set(new TextEncoder().encode(json), 4);
    await expect(decodeXcTile(deflateRawSync(prefix), admit)).rejects.toThrow('XC tile exceeds its budget');
    expect(admit).toHaveBeenCalledTimes(1);
    await expect(decodeXcTile(deflateRawSync(new Uint8Array(XC_TILE_RAW_BYTES + 1), { level: 1 }))).rejects.toThrow();

    // Realistic per-cell summer entropy at 44 flyable frames: 128x128 overflows XC_TILE_BYTES (2 MiB),
    // while stepping down to 96x96 fits inside XC_TILE_BYTES and roundtrips cleanly (#1944).
    const makeNoisySummerTile = (side: number, activeCount: number): XcTile => {
      const cells = side * side, slots = activeCount * cells;
      const openCodes = XC_POLARS.map(() => new Uint8Array(slots));
      const closedCodes = XC_POLARS.map(() => new Uint8Array(slots));
      const dirCodes = XC_POLARS.map(() => new Uint8Array(slots));
      for (let a = 0; a < activeCount; a++) {
        const baseOff = a * cells;
        for (let r = 0; r < side; r++) {
          const rOff = baseOff + r * side;
          for (let c = 0; c < side; c++) {
            const idx = rOff + c;
            let h = (((a + 1) * 73_856_093) ^ ((c + 1) * 19_349_663) ^ ((r + 1) * 83_492_791)) >>> 0;
            h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
            h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
            h = (h ^ (h >>> 16)) >>> 0;
            const baseKm = (h & 0x3f) < 32 ? 15 + ((h >>> 6) & 0x7f) : 0;
            const brg = baseKm > 0 ? encodeXcBearing(((h >>> 13) & 0x1f) * 11.25) : 0;
            for (let p = 0; p < XC_POLARS.length; p++) {
              const jitter = ((h >>> (18 + p * 2)) & 0x03) - 1;
              const scale = 0.8 + p * 0.15;
              openCodes[p]![idx] = baseKm > 0 ? encodeXcKm(Math.max(1, baseKm * scale + jitter)) : 0;
              closedCodes[p]![idx] = baseKm > 0 ? encodeXcKm(Math.max(1, baseKm * scale * 0.7 + jitter)) : 0;
              dirCodes[p]![idx] = brg;
            }
          }
        }
      }
      return {
        model: 'icon-eu',
        buildId: '20260621T060000Z-00000000-0000-0000-0000-000000000001',
        z: XC_DETAIL_ZOOM, x: 16, y: 11,
        bounds: xcTileBounds(XC_DETAIL_ZOOM, 16, 11),
        columns: side, rows: side,
        frames: Array.from({ length: activeCount }, (_, i) => `f${String(i + 1).padStart(3, '0')}`),
        activeFrames: Array.from({ length: activeCount }, (_, i) => i),
        polars: XC_POLARS,
        cellFlags: new Uint8Array(cells).fill(XC_CELL_COVERED | XC_CELL_LAND),
        frameFlags: new Uint8Array(slots).fill(XC_FRAME_DAYLIGHT),
        openCodes,
        closedCodes,
        dirCodes
      };
    };

    const fullSummerRaw = encodeXcTile(makeNoisySummerTile(128, 44));
    expect(fullSummerRaw.byteLength).toBeLessThan(XC_TILE_RAW_BYTES);
    const fullSummerWire = deflateRawSync(fullSummerRaw, { level: 6 });
    expect(fullSummerWire.byteLength).toBeGreaterThan(XC_TILE_BYTES);
    await expect(decodeXcTile(fullSummerWire)).rejects.toThrow('exceeds its budget');

    const steppedSummer = makeNoisySummerTile(96, 44);
    const steppedSummerRaw = encodeXcTile(steppedSummer);
    expect(steppedSummerRaw.byteLength).toBeLessThan(XC_TILE_RAW_BYTES);
    const steppedSummerWire = deflateRawSync(steppedSummerRaw, { level: 6 });
    expect(steppedSummerWire.byteLength).toBeLessThan(XC_TILE_BYTES);
    const steppedDecoded = await decodeXcTile(steppedSummerWire);
    const probe = 14 * 96 * 96 + 48 * 96 + 48;
    expect(steppedDecoded.openCodes[3]![probe]).toBe(steppedSummer.openCodes[3]![probe]);
    expect(steppedDecoded.closedCodes[0]![probe]).toBe(steppedSummer.closedCodes[0]![probe]);
    expect(steppedDecoded.dirCodes![1]![probe]).toBe(steppedSummer.dirCodes![1]![probe]);
  });
});
