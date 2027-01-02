import { expect, it } from 'vitest';
import { STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { planSample, sampleCells } from '@av/contracts/sample-reduction';
import { FINE_CELL, FINE_CELL_OUTPUT, WIND_FINE_CELL_BYTES, WIND_FINE_TILE_SIZE, WIND_HEADER_BYTES, WIND_HEIGHTS, encodeLift, encodeTileMask, toBytePlanes, windColumnBytes } from '@av/contracts/wind-data';
import { decodePackedWindChunk, encodeWindColumns, samplePackedWindColumns } from '@av/records/wind';
import { planTopWind, projectSurface } from '../src/wind-projection';

const grid = { kind: 'regular-latlon', width: 64, height: 64, lon0: 0, lat0: 0, dx: 1, dy: -1, earthRadiusM: 6371000, wrapLongitude: false } as const;
const tileSize = 8, side = WIND_FINE_TILE_SIZE;
const wind = encodeWindColumns(Array.from({ length: tileSize ** 2 }, (_, i) => {
  const surface = { u: i, v: -i };
  return i === 60 ? null : {
    surface: i === 59 ? null : surface,
    levels: Array.from({ length: 26 }, (_, j) => {
      if (i % 5 === 0 && (j < 2 || j === 6)) return null;
      return { height: 100 + (i % 4) * 130 + j * 150, wind: j === 2 ? surface : { u: i - j, v: i + j } };
    })
  };
}));

function fineTile(donor: (x: number, y: number) => { terrain: number; value: number; flags: number }) {
  const cells = new Uint8Array(side ** 2 * WIND_FINE_CELL_BYTES), view = new DataView(cells.buffer);
  for (let i = 0; i < side ** 2; i++) {
    const { terrain, value, flags } = donor(i % side, Math.floor(i / side)), pos = i * WIND_FINE_CELL_BYTES;
    view.setInt16(pos + FINE_CELL.terrain, terrain, true);
    view.setUint16(pos + FINE_CELL.liftMsl, encodeLift(value), true);
    cells[pos + FINE_CELL.mslFlags] = flags;
    cells[pos + FINE_CELL.packed] = FINE_CELL_OUTPUT;
  }
  return toBytePlanes(cells, WIND_FINE_CELL_BYTES);
}

it('clips upper levels to the selected quarters and leaves all surface vectors intact', () => {
  const apply = planTopWind(grid, grid, { tileSize })(9)!.apply;
  const full = wind.slice(), clip = wind.slice();
  const fine = fineTile(() => ({ terrain: 50, value: 2900, flags: STATUS_VALID }));
  apply(full, fine);
  apply(clip, fine, 'wind-tol-1201');
  const { levels, count } = decodePackedWindChunk(clip);
  const stride = windColumnBytes(levels);
  for (let i = 0; i < count; i++) {
    const start = WIND_HEADER_BYTES + i * stride;
    const x = i % tileSize, y = Math.floor(i / tileSize);
    const inside = x >= 2 && x < 6 && y < 4;
    const end = start + (inside ? stride : 9);
    expect(clip.subarray(start, end)).toEqual(full.subarray(start, end));
    if (!inside && clip[start + 8] === STATUS_VALID) {
      for (let j = start + 21; j < start + stride; j += 13) expect(clip[j]).toBe(STATUS_UNAVAILABLE);
    }
  }
});

it.each([1, 2])('matches full columns at dry tops, no-lift and every eligible cloud bracket at subdivision %i', ratio => {
  const fine = { ...grid, width: 64 * ratio, height: 64 * ratio, dx: 1 / ratio, dy: -1 / ratio };
  function donor(x: number, y: number) {
    const terrain = 50 + (x * 73 + y * 547) % 920;
    const none = (x + y) % 4 === 0 || x < 10 * ratio;
    return { terrain, value: none ? terrain : terrain + (x * 175 + y * 695) % 2240, flags: none ? STATUS_NO_LIFT : STATUS_VALID };
  }
  const bytes = wind.slice();
  planTopWind(grid, fine, { tileSize })(9)!.apply(bytes, fineTile(donor));
  const full = decodePackedWindChunk(wind), compact = decodePackedWindChunk(bytes);
  expect(bytes).not.toEqual(wind);
  // Tile 9 covers native rows/columns 8–15. Include exact cells, halfway ties and fractional samples.
  for (let y = 8; y <= 15; y += 0.5) for (let x = 8; x <= 15; x += 0.25) {
    const at = planSample(fine, -y, x)!, plan = planSample(grid, -y, x)!;
    const cells = at.contributors.map(c => donor(c.column, c.row));
    const top = sampleCells(at, cells, 'usable-lift-msl');
    const ground = at.contributors.reduce((sum, c, i) => sum + cells[i]!.terrain * c.weight, 0);
    const offsets = plan.contributors.map(c => (c.row - 8) * tileSize + c.column - 8);
    const compare = (height: number | 'surface') => {
      const sample = (chunk: typeof full) => samplePackedWindColumns(plan, offsets.map(() => chunk), offsets, height);
      expect(sample(compact)).toEqual(sample(full));
    };
    compare(top.value ?? 'surface');
    if (top.value !== null) for (const agl of WIND_HEIGHTS) {
      compare(ground + agl);
      if (ground + agl >= top.value) break;
    }
  }
});

it('preserves complete columns at unresolved seams, unknown donors and masked fine tiles', () => {
  const fine = fineTile(() => ({ terrain: 100, value: 100, flags: STATUS_NO_LIFT }));
  const stride = windColumnBytes(decodePackedWindChunk(wind).levels);
  const column = (bytes: Uint8Array, i: number) => bytes.subarray(WIND_HEADER_BYTES + i * stride, WIND_HEADER_BYTES + (i + 1) * stride);
  fine[FINE_CELL.mslFlags * side ** 2 + 2 * side + 2] = STATUS_UNAVAILABLE;
  const bytes = wind.slice();
  planTopWind(grid, grid, { tileSize })(0)!.apply(bytes, fine);
  expect(column(bytes, 0)).toEqual(column(wind, 0));
  expect(column(bytes, 3 * tileSize + 3)).toEqual(column(wind, 3 * tileSize + 3));
  expect(column(bytes, 6 * tileSize + 6)).not.toEqual(column(wind, 6 * tileSize + 6));
  expect(column(bytes, 60)).toEqual(column(wind, 60));
  const wide = { ...grid, width: 128 };
  // Only native tiles 0 and 9 are present. Tile 9 belongs to fine tile 1.
  const present = new Uint8Array(16);
  present[0] = 1; present[1] = 2;
  const windMask = encodeTileMask(present, 128), fineMask = encodeTileMask(Uint8Array.of(2), 2);
  const plan = planTopWind(wide, wide, { tileSize, windMask, fineMask });
  expect(plan(0)).toBeUndefined();
  expect(plan(1)?.fineSlot).toBe(0);
  expect(planTopWind(grid, { ...grid, lon0: 1 }, { tileSize })(0)).toBeUndefined();
  expect(planTopWind(grid, { ...grid, wrapLongitude: true }, { tileSize })(0)).toBeUndefined();
});

it('rejects malformed columns even when the damaged level would be discarded', () => {
  const bytes = wind.slice();
  bytes[bytes.length - 1] = 7;
  expect(() => projectSurface(bytes)).toThrow('Invalid wind columns');
  expect(() => planTopWind(grid, grid, { tileSize })(0)!.apply(bytes, new Uint8Array())).toThrow('Invalid wind columns');
});
