import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import type { Map } from 'maplibre-gl';
import { prepareGridGeometry, type Grid } from '@av/contracts/geometry';
import { STATUS_NO_LIFT, STATUS_UNAVAILABLE } from '@av/contracts/layers';
import { invMercY, mercY } from '../map/mercator';
import { colourTexel, HATCH_WASH, sampledRamp, type NumericPicture } from './lift-colour';
import { colourView, CPU_MAX_EDGE, cpuLiftHost, createLattice, viewImage } from './cpu-lift-host';
import type { LiftMapLayerProps } from './lift-map-layer';

const models = JSON.parse(readFileSync(new URL('../../../../../packages/contracts/config/models.json', import.meta.url), 'utf8')) as { models: { id: string; grid: Grid }[] };
const gridOf = (id: string) => models.models.find(model => model.id === id)!.grid;
const lambertFixture = (JSON.parse(readFileSync(new URL('../../../../../packages/contracts/src/fixtures/lambert.json', import.meta.url), 'utf8')) as { grid: Grid }).grid;

/** A value ramp that tells texels apart: red and green carry the value, so a texel of misregistration changes the colour. */
const ramp = sampledRamp(0, 6700, (value, out, offset) => { out[offset] = value / 6700 * 255; out[offset + 1] = Math.abs(value * 4 / 6700 % 2 - 1) * 255; out[offset + 2] = 40; out[offset + 3] = 255; });

/** A smooth, everywhere-varying field over a `width` × `height` mosaic. */
function picture(width: number, height: number): NumericPicture {
  const values = new Uint16Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) values[y * width + x] = Math.round(3350 + 3000 * Math.sin(x / 3.1) * Math.cos(y / 2.7));
  return { values, flags: new Uint8Array(width * height), width, height, offset: 0, scale: 1, rampLow: 0, rampSpan: 6700, zeroNoLift: false, hideNonPositive: false, noLift: [0, 0, 0, 0] };
}

type Placement = { stride: number; originX: number; originY: number; width: number; height: number };

/** The colour the GPU mesh puts at (`lat`, `lon`): the grid point there, as a texel of `mosaic`, through `colourTexel`. */
function expected(grid: Grid, mosaic: Placement, image: NumericPicture, lat: number, lon: number, column: number, row: number, height: number): number[] {
  const point = prepareGridGeometry(grid).geographicToGrid(lat, lon - 360 * Math.floor((lon + 180) / 360));
  const out = new Uint8Array(4);
  if (!point) return [0, 0, 0, 0];
  const node = (value: number) => mosaic.stride === 1 ? value : (value - (mosaic.stride - 1) / 2) / mosaic.stride;
  let x = node(point.x) - mosaic.originX + 0.5;
  const y = node(point.y) - mosaic.originY + 0.5, level = Math.ceil(grid.width / mosaic.stride);
  if (grid.wrapLongitude && (x < 0 || x > mosaic.width)) x = ((x % level) + level) % level;
  if (!(x >= 0 && y >= 0 && x <= mosaic.width && y <= mosaic.height)) return [0, 0, 0, 0];
  colourTexel(image, x, y, ramp, out, 0, column, height - 1 - row);
  return [...out];
}

/**
 * Colours `box` and compares every pixel with `expected`; returns the share of pixels off by more than 6 in a channel
 * (the lattice's bilinear step moves the mosaic's edge by a fraction of a pixel) and the drawn share.
 */
function compare(grid: Grid, mosaic: Placement, box: readonly [number, number, number, number], width = 200, height = 160) {
  const image = picture(mosaic.width, mosaic.height), data = new Uint8ClampedArray(width * height * 4);
  colourView(image, ramp, mosaic, grid, prepareGridGeometry(grid), box, { width, height, data } as ImageData);
  const [west, south, east, north] = box;
  let bad = 0, drawn = 0, checked = 0;
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const lon = west + (column + 0.5) / width * (east - west), lat = invMercY(mercY(north) - (row + 0.5) / height * (mercY(north) - mercY(south)));
    const want = expected(grid, mosaic, image, lat, lon, column, row, height), at = (row * width + column) * 4;
    checked++;
    if (want[3]) drawn++;
    if ([0, 1, 2, 3].some(channel => Math.abs(data[at + channel]! - want[channel]!) > 6)) bad++;
  }
  return { bad: bad / checked, drawn: drawn / checked };
}

/** A box around the middle of `mosaic`, reaching past its edges. */
function boxAround(grid: Grid, mosaic: Placement): [number, number, number, number] {
  const geometry = prepareGridGeometry(grid), fine = (node: number) => node * mosaic.stride + (mosaic.stride - 1) / 2;
  const corners = [[0, 0], [mosaic.width, 0], [0, mosaic.height], [mosaic.width, mosaic.height]].map(([u, v]) => geometry.gridToGeographic(fine(mosaic.originX + u! - 0.5), fine(mosaic.originY + v! - 0.5))!);
  const lons = corners.map(point => point.lon), lats = corners.map(point => point.lat);
  const padLon = (Math.max(...lons) - Math.min(...lons)) * 0.1, padLat = (Math.max(...lats) - Math.min(...lats)) * 0.1;
  return [Math.min(...lons) - padLon, Math.min(...lats) - padLat, Math.max(...lons) + padLon, Math.max(...lats) + padLat];
}

it.each([
  ['WRF NZ Alps (Lambert, southern)', gridOf('wrf-nz-alps-1p5km-soaring'), { stride: 1, originX: 30, originY: 20, width: 150, height: 120 }],
  ['RRFS CONUS (Lambert), coarse level', gridOf('rrfs-conus-soaring'), { stride: 4, originX: 40, originY: 30, width: 120, height: 90 }],
  ['Lambert fixture, whole grid', lambertFixture, { stride: 1, originX: 0, originY: 0, width: 50, height: 40 }],
  ['HRDPS (rotated lat/lon)', gridOf('hrdps-continental-soaring'), { stride: 8, originX: 100, originY: 40, width: 80, height: 60 }],
  ['ICON-EU (regular)', gridOf('icon-eu-soaring'), { stride: 2, originX: 200, originY: 100, width: 100, height: 80 }]
])('places each pixel where the GPU mesh puts that grid point: %s', (_name, grid, mosaic) => {
  const { bad, drawn } = compare(grid, mosaic, boxAround(grid, mosaic));
  // Off-centre pixels match the projection; only the lattice's bilinear step and ramp rounding differ.
  expect(bad).toBeLessThan(0.005);
  // The box reaches past the mosaic, and those pixels stay clear.
  expect(drawn).toBeGreaterThan(0.4);
  expect(drawn).toBeLessThan(0.95);
});

const lambertPoints = (JSON.parse(readFileSync(new URL('../../../../../packages/contracts/src/fixtures/lambert.json', import.meta.url), 'utf8')) as { controlPoints: { lon: number; lat: number; xM: number; yM: number }[] }).controlPoints;

/**
 * The grid position that `colourView` draws at (`lat`, `lon`), read back from colour. Each mosaic texel holds its own
 * full-grid column (or row) number, texel k of a level of `stride` being grid point k × stride + (stride − 1) / 2; a ramp
 * spanning `expected` ± 2 points puts it in the red channel. The point sits at the centre pixel of a 101 px view.
 */
function drawnGridPoint(grid: Grid, mosaic: Placement, lat: number, lon: number, axis: 'x' | 'y', expected: number): number {
  const scale = 16, values = new Uint16Array(mosaic.width * mosaic.height);
  for (let y = 0; y < mosaic.height; y++) for (let x = 0; x < mosaic.width; x++) values[y * mosaic.width + x] = Math.round(((axis === 'x' ? mosaic.originX + x : mosaic.originY + y) * mosaic.stride + (mosaic.stride - 1) / 2) * scale);
  const image: NumericPicture = { values, flags: new Uint8Array(values.length), width: mosaic.width, height: mosaic.height, offset: 0, scale: 1,
    rampLow: (expected - 2) * scale, rampSpan: 4 * scale, zeroNoLift: false, hideNonPositive: false, noLift: [0, 0, 0, 0] };
  const red = sampledRamp(0, 1, (t, out, offset) => { out[offset] = t * 255; out[offset + 3] = 255; });
  const size = 101, half = 0.02, data = new Uint8ClampedArray(size * size * 4);
  colourView(image, red, mosaic, grid, prepareGridGeometry(grid), [lon - half, invMercY(mercY(lat) - half * Math.PI / 180), lon + half, invMercY(mercY(lat) + half * Math.PI / 180)], { width: size, height: size, data } as ImageData);
  const at = (50 * size + 50) * 4;
  expect(data[at + 3]).toBe(255);
  return expected - 2 + data[at]! / 255 * 4;
}

const lambert = lambertFixture as Extract<Grid, { kind: 'lambert-conformal' }>;
/** Name, grid, mosaic, latitude, longitude, and the grid column and row there from the grid's definition. */
type KnownPoint = [string, Grid, Placement, number, number, number, number];
const knownPoints: KnownPoint[] = [
  // PROJ 9.6.0 control points of the fixture (lambert.json): metres from the projection origin, so grid = (m − x0M) / dxM.
  ...lambertPoints.flatMap(({ lon, lat, xM, yM }) => [1, 2].map(stride => [`Lambert fixture ${lon},${lat} stride ${stride}`, lambertFixture,
    { stride, originX: 0, originY: 0, width: Math.ceil(50 / stride), height: Math.ceil(40 / stride) }, lat, lon, (xM - lambert.x0M) / lambert.dxM, (yM - lambert.y0M) / lambert.dyM] as KnownPoint)),
  // ICON-EU's definition: lon = −23.5 + 0.0625 x, lat = 70.5 − 0.0625 y.
  ['ICON-EU 50 N 10 E, stride 2', gridOf('icon-eu-soaring'), { stride: 2, originX: 250, originY: 150, width: 40, height: 50 }, 50, 10, 536, 328],
  ['ICON-EU 47.3 N 11.4 E, stride 2', gridOf('icon-eu-soaring'), { stride: 2, originX: 250, originY: 150, width: 40, height: 50 }, 47.3, 11.4, 558.4, 371.2],
  // GFS: lon = −180 + 0.25 x, lat = 90 − 0.25 y; past the seam, columns continue from 1440 on the mosaic.
  ['GFS 30 N 178 E', gridOf('gfs-soaring'), { stride: 1, originX: 1400, originY: 200, width: 80, height: 60 }, 30, 178, 1432, 240],
  ['GFS 30 N 178 W', gridOf('gfs-soaring'), { stride: 1, originX: 1400, originY: 200, width: 80, height: 60 }, 30, -178, 1448, 240],
  ['GFS 30 N 182 E (next world copy)', gridOf('gfs-soaring'), { stride: 1, originX: 1400, originY: 200, width: 80, height: 60 }, 30, 182, 1448, 240]
];

it.each(knownPoints)('draws the grid point the projection definition puts at a known place: %s', (_name, grid, mosaic, lat, lon, x, y) => {
  // Within a quarter of a grid point (the 8-bit ramp resolves 1/64).
  expect(Math.abs(drawnGridPoint(grid, mosaic, lat, lon, 'x', x) - x)).toBeLessThan(0.25);
  expect(Math.abs(drawnGridPoint(grid, mosaic, lat, lon, 'y', y) - y)).toBeLessThan(0.25);
});

it('keeps a wrapped grid continuous across the antimeridian, on the mosaic\'s own world copy', () => {
  const grid = gridOf('gfs-soaring');
  // Columns 1400 … 1480: 170° E to 170° W, past the level's last column.
  const mosaic = { stride: 1, originX: 1400, originY: 200, width: 80, height: 60 };
  for (const box of [[172, 25, 188, 33], [-188, 25, -172, 33], [-179, 25, -171, 33]] as const) {
    const { bad, drawn } = compare(grid, mosaic, box);
    expect(bad).toBeLessThan(0.005);
    expect(drawn).toBeGreaterThan(0.95);
  }
});

it('draws a regional grid that ends at the antimeridian only on its own side', () => {
  // ICON over New Zealand: 166° E … 179° E, with lattice nodes about 1.6° apart.
  const { bad, drawn } = compare(gridOf('icon-soaring'), { stride: 1, originX: 0, originY: 0, width: 105, height: 113 }, [150, -52, 200, -26]);
  expect(bad).toBeLessThan(0.005);
  expect(drawn).toBeGreaterThan(0.1);
  expect(drawn).toBeLessThan(0.2);
});

it('colours a view in row slices exactly as in one pass', () => {
  for (const [grid, mosaic, box] of [
    [gridOf('gfs-soaring'), { stride: 1, originX: 1400, originY: 200, width: 80, height: 60 }, [-179, 25, -171, 33]],
    [gridOf('wrf-nz-alps-1p5km-soaring'), { stride: 1, originX: 30, originY: 20, width: 150, height: 120 }, [168, -45.5, 170.5, -43.5]]
  ] as const) {
    const image = picture(mosaic.width, mosaic.height), geometry = prepareGridGeometry(grid);
    const whole = new Uint8ClampedArray(200 * 150 * 4), sliced = new Uint8ClampedArray(200 * 150 * 4);
    colourView(image, ramp, mosaic, grid, geometry, box, { width: 200, height: 150, data: whole } as ImageData);
    const lattice = createLattice(200, 150);
    for (const [from, to] of [[0, 13], [13, 16], [16, 100], [100, 150]]) colourView(image, ramp, mosaic, grid, geometry, box, { width: 200, height: 150, data: sliced } as ImageData, from, to, lattice);
    expect(sliced).toEqual(whole);
  }
});

it('pads the view, keeps it on one world copy and caps the long edge', () => {
  const near = viewImage([170, -46, 175, -42], 7);
  expect(near.box[0]).toBeCloseTo(169.25); expect(near.box[2]).toBeCloseTo(175.75);
  expect(near.width).toBeLessThanOrEqual(CPU_MAX_EDGE); expect(near.height).toBe(CPU_MAX_EDGE);
  const across = viewImage([520, 10, 540, 20], 5);
  expect(across.box[0]).toBeCloseTo(157); expect(across.box[2]).toBeCloseTo(183);
  const world = viewImage([-400, -80, 400, 80], 0);
  expect(world.box[2] - world.box[0]).toBe(360);
  const small = viewImage([0, 0, 0.1, 0.1], 10);
  expect(Math.max(small.width, small.height)).toBeLessThan(CPU_MAX_EDGE);
  expect(small.width).toBe(Math.round(0.13 / 360 * 512 * 2 ** 10));
  // Texels of 20 CSS px: 4 pixels each.
  expect(viewImage([0, 0, 0.1, 0.1], 10, 20).width).toBe(Math.round(0.13 / 360 * 512 * 2 ** 10 * 4 / 20));
});

afterEach(() => { vi.useRealTimers(); });

function fakeMap() {
  const sources = new globalThis.Map<string, { updateImage: ReturnType<typeof vi.fn> }>(), layers = new globalThis.Map<string, Record<string, unknown>>();
  const handlers: Record<string, (() => void)[]> = {};
  const map = {
    on: (name: string, listener: () => void) => { (handlers[name] ??= []).push(listener); },
    off: (name: string, listener: () => void) => { handlers[name] = (handlers[name] ?? []).filter(item => item !== listener); },
    getBounds: () => ({ getWest: () => 169, getEast: () => 170, getSouth: () => -45, getNorth: () => -44 }),
    getZoom: () => 6,
    getTerrain: () => null,
    getLayer: (id: string) => layers.get(id),
    getSource: (id: string) => sources.get(id),
    addSource: vi.fn((id: string) => { sources.set(id, { updateImage: vi.fn() }); }),
    addLayer: vi.fn((layer: { id: string; paint: Record<string, unknown> }) => { layers.set(layer.id, { ...layer.paint }); }),
    removeLayer: (id: string) => layers.delete(id),
    removeSource: (id: string) => sources.delete(id),
    setPaintProperty: (id: string, name: string, value: unknown) => { layers.get(id)![name] = value; }
  };
  return { map, sources, layers, emit: (name: string) => handlers[name]?.forEach(handler => handler()) };
}

/** Tasks the host posts, run by hand. */
function taskQueue() {
  const queue: (() => void)[] = [];
  return { post: (task: () => void) => { queue.push(task); }, get length() { return queue.length; }, next() { queue.shift()?.(); }, run() { let ran = 0; while (queue.length) { queue.shift()!(); ran++; } return ran; } };
}

const stubImageData = () => vi.stubGlobal('ImageData', class { readonly data: Uint8ClampedArray; constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); } });
const nzAlps = gridOf('wrf-nz-alps-1p5km-soaring'), nzMosaic = { stride: 1, originX: 100, originY: 30, width: 60, height: 60 };

it('keeps the GFS mask edge and hazard hatch when a close terrain view spans a fraction of a cell', () => {
  stubImageData();
  const { map, sources } = fakeMap(), tasks = taskQueue();
  const host = cpuLiftHost({
    ...map, getTerrain: () => ({ source: 'dem' }), getZoom: () => 13,
    // Adjacent cells centred on 29.25° and 29.50° meet at 29.375°.
    getBounds: () => ({ getWest: () => 29.355, getEast: () => 29.395, getSouth: () => -29.07, getNorth: () => -29.03 })
  } as unknown as Map, tasks.post);
  const mosaic = { stride: 1, originX: 837, originY: 476, width: 2, height: 1 };
  const stars: NumericPicture = { ...picture(2, 1), flags: Uint8Array.of(STATUS_UNAVAILABLE, STATUS_NO_LIFT),
    zeroNoLift: true, hazardShare: true, nearestStatus: true, noLift: [10, 20, 30, 255] };
  host.show({ mosaic, mosaicSerial: 1, picture: stars, ramp, rampSerial: 1, opacity: 1, grid: gridOf('gfs-soaring') });
  tasks.run();
  const { image } = sources.get('av-lift-cpu')!.updateImage.mock.calls[0]![0] as { image: ImageData };
  const alphas = Array.from({ length: image.width }, (_, x) => image.data[4 * x + 3]!);
  expect(Math.max(image.width, image.height)).toBeLessThanOrEqual(CPU_MAX_EDGE);
  expect(alphas.indexOf(255) / image.width).toBeCloseTo(0.5, 1);
  expect(new Set(alphas.slice(0, Math.floor(image.width / 2)))).toEqual(new Set([0]));
  expect(new Set(alphas.slice(Math.ceil(image.width / 2)))).toEqual(new Set([Math.round(255 * HATCH_WASH), 255]));
  host.destroy();
});

it('retries a rejected layer separately and drops its image and queued work on terrain exit', () => {
  vi.useFakeTimers();
  stubImageData();
  const { map, sources, layers, emit } = fakeMap(), tasks = taskQueue(), onDrawn = vi.fn();
  map.addLayer.mockImplementationOnce(() => {});
  const host = cpuLiftHost(map as unknown as Map, tasks.post);
  host.show({ mosaic: nzMosaic, mosaicSerial: 1, picture: picture(60, 60), ramp, rampSerial: 1, opacity: 1, grid: nzAlps, onDrawn });
  tasks.run();
  expect(onDrawn).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1000); tasks.run();
  expect(map.addSource).toHaveBeenCalledOnce();
  expect(map.addLayer).toHaveBeenCalledTimes(2);
  expect(onDrawn).toHaveBeenCalledOnce();
  host.settle!(); host.destroy();
  emit('style.load'); tasks.run();
  expect(sources.size + layers.size).toBe(0);
  expect(map.addSource).toHaveBeenCalledOnce();
});

it('draws once per picture, restyles opacity alone, and recolours when the overlay reports a settle, not on its own', () => {
  stubImageData();
  const { map, sources, layers, emit } = fakeMap(), tasks = taskQueue();
  const onDrawn = vi.fn(), onFailed = vi.fn();
  const values = picture(60, 60);
  const props = (serial: number, opacity = 1): Omit<LiftMapLayerProps, 'beforeId'> => ({ mosaic: nzMosaic, mosaicSerial: serial, picture: values, ramp, rampSerial: 1, opacity, grid: nzAlps, onDrawn, onFailed });
  const host = cpuLiftHost(map as unknown as Map, tasks.post);
  const first = props(1);
  expect(host.show(first)).toBe(true);
  expect(onDrawn).not.toHaveBeenCalled();
  tasks.run();
  const update = sources.get('av-lift-cpu')!.updateImage;
  expect(update).toHaveBeenCalledOnce();
  expect(onDrawn).toHaveBeenCalledWith(1);
  const drawn = update.mock.calls[0]![0] as { image: ImageData; coordinates: number[][] };
  expect(drawn.coordinates[0]![0]).toBeCloseTo(168.85); expect(drawn.coordinates[0]![1]).toBeCloseTo(-43.85);
  expect(drawn.image.data.some(value => value > 0)).toBe(true);
  // Same picture at a new opacity: no recolour.
  host.show({ ...first, opacity: 0.4 }); tasks.run();
  expect(update).toHaveBeenCalledOnce();
  expect(layers.get('av-lift-cpu')!['raster-opacity']).toBe(0.4);
  host.show(props(2, 0.4)); tasks.run();
  expect(update).toHaveBeenCalledTimes(2);
  expect(onDrawn).toHaveBeenLastCalledWith(2);
  // The overlay decides: a pan that loads a new mosaic recolours once, with that mosaic.
  emit('moveend'); tasks.run();
  expect(update).toHaveBeenCalledTimes(2);
  host.settle!(); tasks.run();
  expect(update).toHaveBeenCalledTimes(3);
  expect(onDrawn).toHaveBeenCalledTimes(2);
  // Hidden, a settle colours nothing until the picture shows again.
  host.show(props(2, 0)); host.settle!(); tasks.run();
  expect(update).toHaveBeenCalledTimes(3);
  host.show(props(2, 0.4)); tasks.run();
  expect(update).toHaveBeenCalledTimes(4);
  // Colours alternate between two images: MapLibre keeps the shown one, the other is reused.
  const images = update.mock.calls.map(([call]) => (call as { image: ImageData }).image);
  expect(images[2]).toBe(images[0]); expect(images[3]).toBe(images[1]); expect(images[1]).not.toBe(images[0]);
  host.show(null);
  expect(sources.size + layers.size).toBe(0);
  host.settle!(); tasks.run();
  expect(update).toHaveBeenCalledTimes(4);
  expect(onFailed).not.toHaveBeenCalled();
});

it('yields after about 2k pixels past 8 ms, and finishes each colouring so scrubbing shows the hours it passes', () => {
  stubImageData();
  let clock = 0;
  // Each clock read is 5 ms later: a slice colours one batch of rows, then yields.
  vi.spyOn(performance, 'now').mockImplementation(() => clock += 5);
  const { map, sources } = fakeMap(), tasks = taskQueue();
  const onDrawn = vi.fn(), host = cpuLiftHost(map as unknown as Map, tasks.post);
  const props = (serial: number) => ({ mosaic: nzMosaic, mosaicSerial: serial, picture: picture(60, 60), ramp, rampSerial: 1, opacity: 1, grid: nzAlps, onDrawn });
  host.show(props(1));
  // Start and the first slice: one batch only, the rest waits for the next task.
  tasks.next();
  expect(tasks.length).toBe(1);
  expect(sources.size).toBe(0);
  // Pictures arriving mid-colouring wait for it; only the latest of them follows.
  host.show(props(2)); host.show(props(3));
  const slices = tasks.run();
  expect(onDrawn.mock.calls).toEqual([[1], [3]]);
  const update = sources.get('av-lift-cpu')!.updateImage, { image } = update.mock.calls[0]![0] as { image: ImageData };
  expect(update).toHaveBeenCalledTimes(2);
  // Batches of ⌊2048 / width⌋ rows: picture 1's remaining slices, then picture 3's start and slices.
  const batches = Math.ceil(image.height / Math.max(1, Math.floor(2048 / image.width)));
  expect(batches).toBeGreaterThan(3);
  expect(slices).toBe(batches - 1 + 1 + batches - 1);
  // A drag across hours, one new picture per task: hours keep reaching the map, none starves.
  onDrawn.mockClear();
  for (let serial = 4; serial < 4 + 4 * batches; serial++) { host.show(props(serial)); tasks.next(); }
  expect(onDrawn.mock.calls.length).toBeGreaterThanOrEqual(3);
  tasks.run();
  expect(onDrawn).toHaveBeenLastCalledWith(3 + 4 * batches);
});

it('hides the previous hour immediately while a different image is queued', () => {
  stubImageData();
  const { map, layers } = fakeMap(), tasks = taskQueue();
  const host = cpuLiftHost(map as unknown as Map, tasks.post);
  const image = { mosaic: nzMosaic, mosaicSerial: 1, picture: picture(60, 60), ramp, rampSerial: 1, opacity: 1, grid: nzAlps };
  host.show(image); tasks.run();
  host.show({ ...image, mosaicSerial: 2 });
  host.show({ ...image, mosaicSerial: 2, opacity: 0 });
  expect(layers.get('av-lift-cpu')!['raster-opacity']).toBe(0);
  tasks.run();
  expect(layers.get('av-lift-cpu')!['raster-opacity']).toBe(0);
  host.destroy();
});

it('waits for the latest first upload while still flat and yields between slices', () => {
  stubImageData();
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock += 5);
  const { map, sources } = fakeMap(), tasks = taskQueue(), onDrawn = vi.fn();
  const ready = vi.fn(() => expect(sources.get('av-lift-cpu')!.updateImage).toHaveBeenCalledOnce());
  const host = cpuLiftHost(map as unknown as Map, tasks.post, ready);
  const props = (serial: number) => ({ mosaic: nzMosaic, mosaicSerial: serial, picture: picture(60, 60), ramp, rampSerial: 1, opacity: 1, grid: nzAlps, onDrawn });
  host.show(props(1)); tasks.next();
  expect(ready).not.toHaveBeenCalled();
  host.show(props(2)); tasks.run();
  expect(ready).toHaveBeenCalledOnce();
  expect(onDrawn.mock.calls).toEqual([[2]]);
  host.destroy();
});

it.each(['empty', 'hidden'])('does not hold up 3D for an %s Field', mode => {
  const { map } = fakeMap(), tasks = taskQueue(), ready = vi.fn();
  const host = cpuLiftHost(map as unknown as Map, tasks.post, ready);
  host.show(mode === 'empty' ? null : { mosaic: nzMosaic, mosaicSerial: 1, picture: picture(60, 60), ramp, rampSerial: 1, opacity: 0, grid: nzAlps });
  expect(ready).toHaveBeenCalledOnce();
  host.destroy();
});

it('keeps the accepted terrain image through a scrub and a failed upload of the latest hour', () => {
  vi.useFakeTimers();
  stubImageData();
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock += 5);
  const { map, sources } = fakeMap(), tasks = taskQueue(), onDrawn = vi.fn();
  const host = cpuLiftHost({ ...map, getTerrain: () => ({ source: 'dem' }) } as unknown as Map, tasks.post);
  const props = (serial: number) => ({ mosaic: nzMosaic, mosaicSerial: serial, picture: picture(60, 60), ramp, rampSerial: 1, opacity: 1, grid: nzAlps, onDrawn });
  host.show(props(0)); tasks.run();
  const update = sources.get('av-lift-cpu')!.updateImage;
  host.show(props(1)); tasks.next();
  expect(tasks.length).toBe(1);
  host.show(props(2)); host.show(props(3)); tasks.run();
  expect(update).toHaveBeenCalledTimes(2);
  expect(onDrawn.mock.calls).toEqual([[0], [3]]);
  host.show(props(4)); tasks.next();
  host.show(props(5));
  update.mockImplementationOnce(() => { throw new Error('upload rejected'); });
  tasks.run();
  expect(update).toHaveBeenCalledTimes(3);
  expect(onDrawn.mock.calls).toEqual([[0], [3]]);
  vi.advanceTimersByTime(1000); tasks.run();
  expect(update).toHaveBeenCalledTimes(4);
  expect(onDrawn.mock.calls).toEqual([[0], [3], [5]]);
  host.destroy();
});

it('does not restart the first colouring for a repeat call before its image exists', () => {
  stubImageData();
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock += 5);
  const { map, sources, layers } = fakeMap(), tasks = taskQueue();
  const onDrawn = vi.fn(), host = cpuLiftHost(map as unknown as Map, tasks.post);
  const first = { mosaic: nzMosaic, mosaicSerial: 1, picture: picture(60, 60), ramp, rampSerial: 1, opacity: 1, grid: nzAlps, onDrawn };
  host.show(first); tasks.next();
  host.show({ ...first, opacity: 0.5 }); host.show({ ...first, opacity: 0.5 });
  tasks.run();
  expect(sources.get('av-lift-cpu')!.updateImage).toHaveBeenCalledOnce();
  expect(layers.get('av-lift-cpu')!['raster-opacity']).toBe(0.5);
});

it('fills lattice nodes once per view, in slices or not, and reuses them for a new picture', () => {
  const grid = gridOf('gfs-soaring'), mosaic = { stride: 1, originX: 1400, originY: 200, width: 80, height: 60 }, box = [-179, 25, -171, 33] as const;
  const geometry = prepareGridGeometry(grid), project = vi.spyOn(geometry, 'geographicToGrid');
  const lattice = createLattice(200, 150), data = new Uint8ClampedArray(200 * 150 * 4);
  for (const [from, to] of [[0, 13], [13, 16], [16, 100], [100, 150]]) colourView(picture(80, 60), ramp, mosaic, grid, geometry, box, { width: 200, height: 150, data } as ImageData, from, to, lattice);
  expect(project).toHaveBeenCalledTimes(lattice.columns * lattice.rows);
  project.mockClear();
  colourView(picture(80, 60), ramp, mosaic, grid, geometry, box, { width: 200, height: 150, data } as ImageData, 0, 150, lattice);
  expect(project).not.toHaveBeenCalled();
});

it('retries after a failure, and reports one only after three in a row', () => {
  vi.useFakeTimers();
  stubImageData();
  const { map, sources } = fakeMap(), tasks = taskQueue();
  let throws = 1;
  const addSource = map.addSource.getMockImplementation()!;
  map.addSource.mockImplementation((id: string) => { if (throws-- > 0) throw new Error('style not ready'); addSource(id); });
  const onFailed = vi.fn(), onDrawn = vi.fn(), grid = nzAlps;
  const props = (serial: number) => ({ mosaic: { stride: 1, originX: 0, originY: 0, width: 4, height: 4 }, mosaicSerial: serial, picture: picture(4, 4), ramp, rampSerial: 1, opacity: 1, grid, onDrawn, onFailed });
  const host = cpuLiftHost(map as unknown as Map, tasks.post);
  host.show(props(1)); tasks.run();
  expect(onDrawn).not.toHaveBeenCalled();
  // A transient failure: the same picture draws on the retry, with nothing reported.
  vi.advanceTimersByTime(1000); tasks.run();
  expect(onDrawn).toHaveBeenCalledWith(1);
  expect(sources.size).toBe(1);
  // A lasting failure: three attempts in a row, then one report and no more drawing.
  map.getSource('av-lift-cpu')!.updateImage.mockImplementation(() => { throw new Error('out of memory'); });
  host.show(props(2)); tasks.run();
  host.settle!(); tasks.run();
  expect(onFailed).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1000); tasks.run();
  expect(onFailed).toHaveBeenCalledOnce();
  expect(host.show(props(3))).toBe(false);
  vi.runAllTimers(); tasks.run();
  expect(onFailed).toHaveBeenCalledOnce();
  expect(onDrawn).toHaveBeenCalledOnce();
});
