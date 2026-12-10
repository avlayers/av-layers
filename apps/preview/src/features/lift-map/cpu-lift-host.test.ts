import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import type { Map } from 'maplibre-gl';
import { prepareGridGeometry, type Grid } from '@av/contracts/geometry';
import { invMercY, mercY } from '../map/mercator';
import { colourTexel, sampledRamp, type NumericPicture } from './lift-colour';
import { colourView, CPU_MAX_EDGE, cpuLiftHost, viewImage } from './cpu-lift-host';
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
    for (const [from, to] of [[0, 13], [13, 16], [16, 100], [100, 150]]) colourView(image, ramp, mosaic, grid, geometry, box, { width: 200, height: 150, data: sliced } as ImageData, from, to);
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

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function fakeMap() {
  const sources = new globalThis.Map<string, { updateImage: ReturnType<typeof vi.fn> }>(), layers = new globalThis.Map<string, Record<string, unknown>>();
  const handlers: Record<string, (() => void)[]> = {};
  const map = {
    on: (name: string, listener: () => void) => { (handlers[name] ??= []).push(listener); },
    off: (name: string, listener: () => void) => { handlers[name] = (handlers[name] ?? []).filter(item => item !== listener); },
    getBounds: () => ({ getWest: () => 169, getEast: () => 170, getSouth: () => -45, getNorth: () => -44 }),
    getZoom: () => 9,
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

it('draws on settle-free changes once per picture, restyles opacity alone and recolours when the camera settles', () => {
  vi.useFakeTimers();
  vi.stubGlobal('ImageData', class { readonly data: Uint8ClampedArray; constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); } });
  const { map, sources, layers, emit } = fakeMap();
  const grid = gridOf('wrf-nz-alps-1p5km-soaring'), mosaic = { stride: 1, originX: 100, originY: 30, width: 60, height: 60 };
  const onDrawn = vi.fn(), onFailed = vi.fn();
  const values = picture(60, 60);
  const props = (serial: number, opacity = 1): Omit<LiftMapLayerProps, 'beforeId'> => ({ mosaic, mosaicSerial: serial, picture: values, ramp, rampSerial: 1, opacity, grid, onDrawn, onFailed });
  const host = cpuLiftHost(map as unknown as Map);
  const first = props(1);
  expect(host.show(first)).toBe(true);
  expect(onDrawn).not.toHaveBeenCalled();
  vi.runAllTimers();
  const update = sources.get('av-lift-cpu')!.updateImage;
  expect(update).toHaveBeenCalledOnce();
  expect(onDrawn).toHaveBeenCalledWith(1);
  const drawn = update.mock.calls[0]![0] as { image: ImageData; coordinates: number[][] };
  expect(drawn.coordinates[0]![0]).toBeCloseTo(168.85); expect(drawn.coordinates[0]![1]).toBeCloseTo(-43.85);
  expect(drawn.image.data.some(value => value > 0)).toBe(true);
  // Same picture at a new opacity: no recolour.
  host.show({ ...first, opacity: 0.4 }); vi.runAllTimers();
  expect(update).toHaveBeenCalledOnce();
  expect(layers.get('av-lift-cpu')!['raster-opacity']).toBe(0.4);
  host.show(props(2, 0.4)); vi.runAllTimers();
  expect(update).toHaveBeenCalledTimes(2);
  expect(onDrawn).toHaveBeenLastCalledWith(2);
  emit('moveend'); vi.runAllTimers();
  expect(update).toHaveBeenCalledTimes(3);
  expect(onDrawn).toHaveBeenCalledTimes(2);
  // Hidden, a settle colours nothing until the picture shows again.
  host.show(props(2, 0)); emit('moveend'); vi.runAllTimers();
  expect(update).toHaveBeenCalledTimes(3);
  host.show(props(2, 0.4)); vi.runAllTimers();
  expect(update).toHaveBeenCalledTimes(4);
  host.show(null);
  expect(sources.size + layers.size).toBe(0);
  emit('moveend'); vi.runAllTimers();
  expect(update).toHaveBeenCalledTimes(4);
  expect(onFailed).not.toHaveBeenCalled();
});

it('yields between slices and restarts for a picture that arrives mid-colouring, drawing only the latest', () => {
  vi.useFakeTimers();
  vi.stubGlobal('ImageData', class { readonly data: Uint8ClampedArray; constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); } });
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock += 5);
  const { map, sources } = fakeMap(), grid = gridOf('wrf-nz-alps-1p5km-soaring'), mosaic = { stride: 1, originX: 100, originY: 30, width: 60, height: 60 };
  const onDrawn = vi.fn(), host = cpuLiftHost(map as unknown as Map);
  const props = (serial: number) => ({ mosaic, mosaicSerial: serial, picture: picture(60, 60), ramp, rampSerial: 1, opacity: 1, grid, onDrawn });
  host.show(props(1));
  vi.advanceTimersToNextTimer();
  // One slice ran; the rest waits for the next task.
  expect(vi.getTimerCount()).toBe(1);
  expect(sources.size).toBe(0);
  host.show(props(2));
  vi.runAllTimers();
  expect(onDrawn.mock.calls).toEqual([[2]]);
  expect(sources.get('av-lift-cpu')!.updateImage).toHaveBeenCalledOnce();
});

it('reports a failure to draw once, and stops drawing', () => {
  vi.useFakeTimers();
  const { map } = fakeMap();
  map.addSource.mockImplementation(() => { throw new Error('no image source'); });
  vi.stubGlobal('ImageData', class { readonly data: Uint8ClampedArray; constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); } });
  const onFailed = vi.fn(), onDrawn = vi.fn(), grid = gridOf('wrf-nz-alps-1p5km-soaring');
  const host = cpuLiftHost(map as unknown as Map);
  host.show({ mosaic: { stride: 1, originX: 0, originY: 0, width: 4, height: 4 }, mosaicSerial: 1, picture: picture(4, 4), ramp, rampSerial: 1, opacity: 1, grid, onDrawn, onFailed });
  vi.runAllTimers();
  expect(onFailed).toHaveBeenCalledOnce();
  expect(onDrawn).not.toHaveBeenCalled();
  expect(host.show({ mosaic: { stride: 1, originX: 0, originY: 0, width: 4, height: 4 }, mosaicSerial: 2, picture: picture(4, 4), ramp, rampSerial: 1, opacity: 1, grid, onDrawn, onFailed })).toBe(false);
  vi.runAllTimers();
  expect(onFailed).toHaveBeenCalledOnce();
});
