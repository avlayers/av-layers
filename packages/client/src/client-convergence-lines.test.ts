import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import type { FieldMosaic } from './client-field-map.ts';
import { prepareGridGeometry, type Grid } from '@av/contracts/geometry';
import { STATUS_NO_LIFT } from '@av/contracts/layers';
import { convergenceLines, halve, type ConvergenceLineCollection } from './client-convergence-lines.ts';

// 15 × 15 cells of 0.01° (about 1.1 km, 16.7 km north to south): the fine scale class, 1 m/s per ramp unit.
const size = 15, mid = 7;
const grid: Grid = { kind: 'regular-latlon', earthRadiusM: 6371229, width: size, height: size, lon0: 10, lat0: 45.14, dx: 0.01, dy: -0.01, wrapLongitude: false };
const scale = 1;

function mosaic(value: (x: number, y: number) => number): FieldMosaic {
  return {
    buildId: 'b', frame: 'f', layer: 'bl-convergence', stride: 1, originX: 0, originY: 0, width: size, height: size, scale: 1000, offset: 32768,
    values: Uint16Array.from({ length: size * size }, (_, i) => Math.round(value(i % size, Math.floor(i / size)) * 1000 + 32768)), flags: new Uint8Array(size * size), bytes: 3 * size * size, release() {}
  };
}

it('traces both ascent levels around a north-south line in lon/lat', () => {
  // 1.8 m/s on the middle column, falling off by 0.6 m/s a column.
  const lines = convergenceLines(mosaic(x => 1.8 - 0.6 * Math.abs(x - mid)), 'bl-convergence', grid);
  const strong = lines.features.filter(line => line.properties.strong), weak = lines.features.filter(line => !line.properties.strong);
  expect(strong.length).toBeGreaterThan(0);
  expect(weak.length).toBeGreaterThan(0);
  for (const line of lines.features) for (const [lon, lat] of line.geometry.coordinates) {
    expect(lon).toBeGreaterThan(10); expect(lon).toBeLessThan(10.14);
    expect(lat).toBeGreaterThanOrEqual(45 - 1e-9); expect(lat).toBeLessThanOrEqual(45.14 + 1e-9);
  }
  // The strong level, 0.87 × scale m/s, sits 0.6 m/s steps from the 1.8 m/s crest.
  const offset = (1.8 - 0.87 * scale) / 0.6 * 0.01;
  expect(Math.min(...strong.flatMap(line => line.geometry.coordinates.map(([lon]) => Math.abs(lon - 10.07 + offset))))).toBeLessThan(1e-3);
});

it('draws nothing through cells it did not evaluate', () => {
  const field = mosaic(x => 1.8 - 0.6 * Math.abs(x - mid));
  field.flags.fill(STATUS_NO_LIFT);
  expect(convergenceLines(field, 'bl-convergence', grid).features).toHaveLength(0);
});

it('keeps a line along or across the antimeridian continuous', () => {
  const wrapped: Grid = { ...grid, lon0: 179.97 };
  // North-south lines beside it, east-west lines crossing it, and closed rings around it.
  for (const value of [(x: number) => 1.8 - 0.6 * Math.abs(x - mid), (_: number, y: number) => 1.8 - 0.6 * Math.abs(y - mid),
    (x: number, y: number) => 1.8 - 0.9 * Math.abs(Math.hypot(x - mid, y - mid) - 5)]) {
    const lines = convergenceLines(mosaic(value), 'bl-convergence', wrapped).features;
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const lons = line.geometry.coordinates.map(([lon]) => lon);
      expect(Math.max(...lons) - Math.min(...lons)).toBeLessThan(0.15);
    }
  }
});

it('splits a line where its points fall off the grid geometry', () => {
  const geometry = prepareGridGeometry(grid), lines = convergenceLines(mosaic(x => 1.8 - 0.6 * Math.abs(x - mid)), 'bl-convergence', grid, {
    ...geometry, gridToGeographic: (x, y) => y > 1.5 && y < 2.5 ? null : geometry.gridToGeographic(x, y)
  });
  expect(lines.features.length).toBeGreaterThan(0);
  for (const line of lines.features) for (const point of line.geometry.coordinates) expect(point.every(Number.isFinite)).toBe(true);
});

it('draws a contour only where it spans 6 km', () => {
  // A round peak 4.5 km across and a line 4 km long draw nothing; the same line 8 km long draws.
  expect(convergenceLines(mosaic((x, y) => 1.8 - 0.65 * Math.hypot(x - mid, y - mid)), 'bl-convergence', grid).features).toHaveLength(0);
  expect(convergenceLines(mosaic((x, y) => Math.abs(y - mid) <= 1 ? 1.8 - 0.9 * Math.abs(x - mid) : 0), 'bl-convergence', grid).features).toHaveLength(0);
  expect(convergenceLines(mosaic((x, y) => Math.abs(y - mid) <= 3 ? 1.8 - 0.9 * Math.abs(x - mid) : 0), 'bl-convergence', grid).features.length).toBeGreaterThan(0);
  // A bent line and a closed ring of lift are lines too.
  expect(convergenceLines(mosaic((x, y) => 1.8 - 0.6 * Math.min(y <= mid ? Math.abs(x - 3) : 9, x >= 3 ? Math.abs(y - mid) : 9)), 'bl-convergence', grid).features.length).toBeGreaterThan(0);
  expect(convergenceLines(mosaic((x, y) => 1.8 - 0.9 * Math.abs(Math.hypot(x - mid, y - mid) - 5)), 'bl-convergence', grid).features.length).toBeGreaterThan(0);
});

it('draws the same contour or less when the edge of the view cuts it', () => {
  // The round peak that draws nothing whole draws nothing with its centre on the edge either.
  for (const centre of [0, 1, 2]) expect(convergenceLines(mosaic((x, y) => 1.8 - 0.65 * Math.hypot(x - centre, y - mid)), 'bl-convergence', grid).features).toHaveLength(0);
});

it('keeps the pieces of a line that cells it did not evaluate break up', () => {
  const field = mosaic(x => 1.8 - 0.6 * Math.abs(x - mid));
  for (let x = 0; x < size; x++) field.flags[7 * size + x] = STATUS_NO_LIFT;
  expect(convergenceLines(field, 'bl-convergence', grid).features.length).toBeGreaterThan(1);
});

it('asks for three texels where they span more than 6 km', () => {
  // 0.035° cells (3.9 km): a peak whose contour spans about 11 km, under three cells.
  const coarser: Grid = { ...grid, dx: 0.035, dy: -0.035, lat0: 45.49 };
  expect(convergenceLines(mosaic((x, y) => 1.8 - 1.14 * Math.hypot(x - mid, y - mid)), 'bl-convergence', coarser).features).toHaveLength(0);
  expect(convergenceLines(mosaic((x, y) => 1.8 - 0.6 * Math.hypot(x - mid, y - mid)), 'bl-convergence', coarser).features.length).toBeGreaterThan(0);
  // Texels of 3 × 3 cells (3.3 km) on the fine grid: a peak spanning about 8 km, under three texels.
  const wide: Grid = { ...grid, width: 3 * size, height: 3 * size, lat0: 45.44 };
  expect(convergenceLines({ ...mosaic((x, y) => 1.8 - 1.31 * Math.hypot(x - mid, y - mid)), stride: 3 }, 'bl-convergence', wide).features).toHaveLength(0);
  expect(convergenceLines({ ...mosaic((x, y) => 1.8 - 0.6 * Math.hypot(x - mid, y - mid)), stride: 3 }, 'bl-convergence', wide).features.length).toBeGreaterThan(0);
});

it('draws no lines on grids too coarse to resolve them', () => {
  const coarse: Grid = { ...grid, dx: 0.25, dy: -0.25 };
  expect(convergenceLines(mosaic(x => 1.8 - 0.6 * Math.abs(x - mid)), 'bl-convergence', coarse).features).toHaveLength(0);
});

it('traces a large mosaic at half resolution in the same place', () => {
  // 600 × 600 texels of a north-south ridge on column 300; the scale class is the same as the small fixture's.
  const wideSize = 600, wide: Grid = { ...grid, width: wideSize, height: wideSize };
  const field: FieldMosaic = { ...mosaic(() => 0), width: wideSize, height: wideSize,
    values: Uint16Array.from({ length: wideSize * wideSize }, (_, i) => Math.round(Math.max(-0.6, 1.8 - 0.06 * Math.abs((i % wideSize) - 300)) * 1000 + 32768)),
    flags: new Uint8Array(wideSize * wideSize) };
  const lines = convergenceLines(field, 'bl-convergence', wide).features, strong = lines.filter(line => line.properties.strong);
  expect(strong.length).toBeGreaterThan(0);
  const offset = (1.8 - 0.87 * scale) / 0.06 * 0.01;
  for (const line of strong) for (const [lon] of line.geometry.coordinates) expect(Math.min(Math.abs(lon - 13 + offset), Math.abs(lon - 13 - offset))).toBeLessThan(0.012);
});

/** A `side` × `side` mosaic of `value(x, y)` m/s on the fixture's 0.01° cells: 300 traces at full resolution (phone), 600 at half (desktop). */
function sized(side: number, value: (x: number, y: number) => number): { field: FieldMosaic; grid: Grid } {
  return { grid: { ...grid, width: side, height: side }, field: { ...mosaic(() => 0), width: side, height: side,
    values: Uint16Array.from({ length: side * side }, (_, i) => Math.round(value(i % side, Math.floor(i / side)) * 1000 + 32768)), flags: new Uint8Array(side * side) } };
}
/** The thin lines traced on `value`, as texel coordinates. */
const thinAt = (side: number, value: (x: number, y: number) => number): [number, number][][] => {
  const { field, grid: sizedGrid } = sized(side, value);
  return convergenceLines(field, 'bl-convergence', sizedGrid).features.filter(line => !line.properties.strong)
    .map(line => line.geometry.coordinates.map(([lon, lat]) => [(lon - 10) / 0.01, (45.14 - lat) / 0.01] as [number, number]));
};

it('traces a one-texel line at the thin level on phone and desktop mosaics, straight or diagonal, at either alignment', () => {
  for (const side of [300, 600]) {
    // 0.55 m/s down one column, just over the 0.49 thin level.
    for (const column of [150, 151]) {
      const lines = thinAt(side, x => x === column ? 0.55 : 0);
      expect(lines.length, `${side} column ${column}`).toBeGreaterThan(0);
      for (const line of lines) for (const [x] of line) expect(Math.abs(x - column), `${side} column ${column}`).toBeLessThan(1.5);
    }
    // 1.0 m/s on a diagonal: its saddles hold the line together at the 0.49 level, at native and halved detail alike.
    for (const shift of [0, 1]) {
      const lines = thinAt(side, (x, y) => x === y + shift ? 1 : 0);
      expect(lines.length, `${side} diagonal ${shift}`).toBeGreaterThan(0);
      expect(Math.max(...lines.map(line => Math.hypot(line.at(-1)![0] - line[0]![0], line.at(-1)![1] - line[0]![1]))), `${side} diagonal ${shift}`).toBeGreaterThan(100);
      for (const line of lines) for (const [x, y] of line) expect(Math.abs(x - y - shift), `${side} diagonal ${shift}`).toBeLessThan(2.5);
    }
  }
});

it('drops a lone spike on phone and desktop mosaics', () => {
  for (const side of [300, 600]) for (const at of [150, 151]) {
    const { field, grid: sizedGrid } = sized(side, (x, y) => x === at && y === at ? 1.5 : 0);
    expect(convergenceLines(field, 'bl-convergence', sizedGrid).features, `${side} at ${at}`).toHaveLength(0);
  }
  // One texel in four at 1.5 m/s inside a band: each is a spike among zeros, so no block reaches the first level.
  const { field, grid: sizedGrid } = sized(600, (x, y) => y > 100 && y < 500 && x % 2 === 0 && y % 2 === 0 ? 1.5 : 0);
  expect(convergenceLines(field, 'bl-convergence', sizedGrid).features).toHaveLength(0);
});

it('leaves a halved block with one evaluated texel out of the trace', () => {
  // A two-texel 0.55 m/s band on columns 151 and 152 of the desktop mosaic. The blocks over columns 150–151 keep one evaluated
  // texel each, on the band: invalid, so only the band's east edge traces, near column 152.7.
  const { field, grid: sizedGrid } = sized(600, x => x === 151 || x === 152 ? 0.55 : 0);
  for (let y = 0; y < 600; y++) for (const x of [150, 151]) if (x === 150 || y % 2 === 1) field.flags[y * 600 + x] = STATUS_NO_LIFT;
  const xs = convergenceLines(field, 'bl-convergence', sizedGrid).features.filter(line => !line.properties.strong)
    .flatMap(line => line.geometry.coordinates.map(([lon]) => (lon - 10) / 0.01));
  expect(xs.length).toBeGreaterThan(0);
  expect(Math.min(...xs)).toBeGreaterThan(152);
});

/** The fixture's grid at `side` cells of 0.027° (3 km north to south). */
const cells3km = (side: number): Grid => ({ ...grid, width: side, height: side, lat0: 60, dx: 0.027, dy: -0.027 });

/** Lines of each level traced through `value` (m/s within 20 texels of texel 30, 30) on 3 km cells: on a phone mosaic at full resolution and on a desktop one, halved. */
function phoneAndDesktop(value: (x: number, y: number) => number): { phone: number[]; desktop: number[] } {
  const [phone, desktop] = [60, 502].map(side => {
    const field: FieldMosaic = { ...mosaic(() => 0), width: side, height: side, values: new Uint16Array(side * side).fill(32768), flags: new Uint8Array(side * side) };
    for (let y = 10; y <= 50; y++) for (let x = 10; x <= 50; x++) field.values[y * side + x] = Math.round(value(x, y) * 1000 + 32768);
    const lines = convergenceLines(field, 'bl-convergence', cells3km(side)).features;
    return [false, true].map(strong => lines.filter(line => line.properties.strong === strong).length);
  });
  return { phone: phone!, desktop: desktop! };
}

it('draws the same borderline lines on a desktop mosaic as on a phone', () => {
  // 36 smooth blobs around the least drawn extent: narrow and wide, just over the thin level and strong, where the centre falls on the 2×2 blocks, and shape.
  const differing: string[] = [];
  for (const sigma of [1, 2]) for (const peak of [0.5, 1.2]) for (const shift of [0, 0.5, 1]) for (const [wide, tall] of [[1, 1], [2, 1], [1, 2]] as const) {
    const { phone, desktop } = phoneAndDesktop((x, y) => peak * Math.exp(-(((x - 30 - shift) / (sigma * wide)) ** 2 + ((y - 30 - shift) / (sigma * tall)) ** 2) / 2));
    if (String(phone) !== String(desktop)) differing.push(`σ ${sigma} peak ${peak} shift ${shift} ${wide}×${tall}: phone ${phone}, desktop ${desktop}`);
  }
  expect(differing).toEqual([]);
  // Features of two to four texels that straddle the blocks.
  for (const value of [(x: number, y: number) => y === 30 && (x === 31 || x === 32) ? 1.5 : 0, (x: number, y: number) => (x === 31 || x === 32) && (y === 31 || y === 32) ? 0.8 : 0,
    (x: number, y: number) => y === 30 && x >= 31 && x <= 33 ? 1.5 : 0]) {
    const { phone, desktop } = phoneAndDesktop(value);
    expect(desktop).toEqual(phone);
  }
});

it('judges at most 64 borderline lines a trace at full resolution', () => {
  // 2 × 2 texels at 0.8 m/s straddling the blocks draw a short line when halved and none at full resolution: 70 of them leave 6.
  const side = 502, field: FieldMosaic = { ...mosaic(() => 0), width: side, height: side, values: new Uint16Array(side * side).fill(32768), flags: new Uint8Array(side * side) };
  for (let n = 0; n < 70; n++) for (const [dx, dy] of [[1, 1], [2, 1], [1, 2], [2, 2]] as const) field.values[(20 + 40 * Math.floor(n / 10) + dy) * side + 20 + 40 * (n % 10) + dx] = 32768 + 800;
  expect(convergenceLines(field, 'bl-convergence', cells3km(side)).features).toHaveLength(6);
});

/** `halve` as first written, every valid texel scanning its 8 neighbours: the oracle for the shortcut. */
function halveSlow(values: ArrayLike<number>, valid: Uint8Array, width: number, height: number) {
  const w = width >> 1, h = height >> 1, peaks = new Float32Array(w * h), ok = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let peak = -Infinity, count = 0;
    for (let corner = 0; corner < 4; corner++) {
      const tx = 2 * x + (corner & 1), ty = 2 * y + (corner >> 1), i = ty * width + tx;
      if (!valid[i]) continue;
      count++;
      let neighbour = -Infinity;
      for (let ny = Math.max(0, ty - 1); ny <= Math.min(height - 1, ty + 1); ny++) for (let nx = Math.max(0, tx - 1); nx <= Math.min(width - 1, tx + 1); nx++) {
        const n = ny * width + nx;
        if (n !== i && valid[n] && values[n]! > neighbour) neighbour = values[n]!;
      }
      peak = Math.max(peak, Math.min(values[i]!, neighbour));
    }
    if (count >= 2) { peaks[y * w + x] = peak; ok[y * w + x] = 1; }
  }
  return { values: peaks, valid: ok, width: w, height: h };
}

it('halves to the same blocks as the per-texel scan, through gaps, edges, odd sizes and ties', () => {
  let seed = 0x9e3779b9;
  const random = () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  for (let run = 0; run < 4000; run++) {
    // 1–12 texels a side, so most blocks touch an edge; few distinct values, so ties are common; anywhere from all to no texels valid.
    const width = 1 + Math.floor(random() * 12), height = 1 + Math.floor(random() * 12), spread = 2 + Math.floor(random() * 6), gaps = random() < 0.2 ? 0 : random();
    const values = run % 2 ? Uint16Array.from({ length: width * height }, () => 32768 + Math.floor(random() * spread)) : Float32Array.from({ length: width * height }, () => Math.floor(random() * spread) - random() * (run % 4 ? 0 : 1));
    const valid = Uint8Array.from({ length: width * height }, () => random() < gaps ? 0 : 1);
    expect(halve(values, valid, width, height), `run ${run}: ${width}×${height}`).toEqual(halveSlow(values, valid, width, height));
  }
});

it('judges a speck beside a line on its own texels, as a phone does', () => {
  // 3 km cells; a 1.5 m/s line on row 20 and a two-texel 0.8 m/s speck four rows under it, on a phone mosaic and a halved desktop one.
  const counts = (side: number) => {
    const cells: Grid = { ...grid, width: side, height: side, lat0: 60, dx: 0.027, dy: -0.027 };
    const { field } = sized(side, (x, y) => y === 20 && x >= 12 && x <= 48 ? 1.5 : y === 24 && (x === 30 || x === 31) ? 0.8 : 0);
    const lines = convergenceLines(field, 'bl-convergence', cells).features;
    return [lines.filter(line => !line.properties.strong).length, lines.filter(line => line.properties.strong).length];
  };
  expect(counts(60)).toEqual([1, 1]);
  expect(counts(502)).toEqual(counts(60));
});

it('judges a speck beside a diagonal line on its own texels', () => {
  // The diagonal's box covers the speck's whole window; none of its points lie on the speck's texels.
  const counts = (side: number) => {
    const cells: Grid = { ...grid, width: side, height: side, lat0: 60, dx: 0.027, dy: -0.027 };
    const { field } = sized(side, (x, y) => x === y && x >= 8 && x <= 52 ? 1.5 : y === 24 && (x === 30 || x === 31) ? 0.8 : 0);
    const lines = convergenceLines(field, 'bl-convergence', cells).features;
    return [lines.filter(line => !line.properties.strong).length, lines.filter(line => line.properties.strong).length];
  };
  expect(counts(502)).toEqual(counts(60));
});

it('traces a recorded real day as the map drew it before the tracer moved', () => {
  // WRF NZ 1.5 km, bl-convergence native cells around -44, 170 (f039 of its 2026-12-27 run), with the lines the
  // preview's own tracer drew from it on main; a parity run over 113 frames of three models matched it exactly.
  const fixture = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/convergence-wrf-nz.json.gz', import.meta.url))).toString());
  const values = Buffer.from(fixture.mosaic.values, 'base64'), flags = Buffer.from(fixture.mosaic.flags, 'base64');
  const recorded: FieldMosaic = { ...fixture.mosaic, buildId: fixture.buildId, frame: fixture.frame, bytes: 0, release() {},
    values: new Uint16Array(values.buffer, values.byteOffset, values.byteLength / 2).slice(), flags: new Uint8Array(flags) };
  const lines = convergenceLines(recorded, 'bl-convergence', fixture.grid);
  expect(lines.features.length).toBe(10);
  // Projection math differs by a few last bits on arm64. Compare every vertex to within 0.1 micrometres.
  const expected: ConvergenceLineCollection = fixture.lines;
  expect(lines).toEqual({
    ...expected,
    features: expected.features.map(line => ({
      ...line,
      geometry: { ...line.geometry, coordinates: line.geometry.coordinates.map(point => point.map(n => expect.closeTo(n, 12))) }
    }))
  });
});
