import { describe, expect, it, vi } from 'vitest';
import type { ChannelView } from '../../channels/channel';
import type { GridGeometry } from '@av/contracts/geometry';
import { CLOUD_CUMULUS, CLOUD_LAND, CLOUD_TIER_SHIFT } from '@av/contracts/wind-data';
import { STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { CloudBaseLinesChannel, cloudBaseLines, cloudNote } from './cloud-base-lines';
import { prepareCloudPlanes, sampleCloud } from './cloud-base-prep';

const SIZE = 24, OFFSET = 1000;
/** Cumulus over the left `drawnColumns` columns, its base rising 100 m per column from 300 m; blue beyond. */
function planes(drawnColumns = SIZE) {
  const values = new Uint16Array(SIZE * SIZE), flags = new Uint8Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    values[y * SIZE + x] = 300 + 100 * x + OFFSET;
    flags[y * SIZE + x] = (x < drawnColumns ? CLOUD_CUMULUS << CLOUD_TIER_SHIFT : 0) | CLOUD_LAND;
  }
  return prepareCloudPlanes(values, flags, SIZE, SIZE, OFFSET, 1);
}
// Texel nodes as lon/lat: node k at k + 0.5 in texel coordinates.
const geometry = { gridToGeographic: (x: number, y: number) => ({ lon: x, lat: y }) } as unknown as GridGeometry;
const mosaic = { stride: 1, originX: 0, originY: 0 };

describe('Cloud base lines', () => {
  it('runs where the blended base the fill colours by equals its level', () => {
    const cloud = planes(), lines = cloudBaseLines(cloud, mosaic, geometry, 'metric'), out = { tier: 0, hills: false, base: 0 };
    const thousand = lines.features.filter(line => line.properties.label === '1000');
    expect(thousand.length).toBeGreaterThan(0);
    for (const line of thousand) for (const [lon, lat] of line.geometry.coordinates) {
      expect(Math.abs(sampleCloud(cloud, lon + 0.5, lat + 0.5, out).base - 1000)).toBeLessThan(50);
    }
    expect(lines.features.map(line => line.properties.label)).toContain('2500');
  });

  it('draws only over cumulus, and in feet in imperial', () => {
    const labels = (lines: ReturnType<typeof cloudBaseLines>) => new Set(lines.features.map(line => line.properties.label));
    expect([...labels(cloudBaseLines(planes(10), mosaic, geometry, 'metric'))]).toEqual(['500', '1000']);
    expect([...labels(cloudBaseLines(planes(), mosaic, geometry, 'imperial'))]).toEqual(['1500', '3000', '4500', '6000', '7500']);
  });
});

describe('Cloud base note', () => {
  // Sydney on 15 January: sunrise about 19 UTC the day before, sunset about 09 UTC.
  const sydney = { lat: -33.9, lng: 151.2 }, at = (utc: string) => Date.parse(`2026-01-15T${utc}:00Z`), all = [0, 0, SIZE, SIZE] as const;
  const known = new Uint8Array(SIZE * SIZE).fill(STATUS_VALID);
  it('stays empty while anything above blue draws in view, at any hour', () => {
    expect(cloudNote(planes(), known, all, sydney, at('02:00'))).toBe('');
    expect(cloudNote(planes(), known, all, sydney, at('13:00'))).toBe('');
  });
  it('says night at the map centre, else no cumulus, over a view with nothing drawn', () => {
    const blue = planes(0);
    expect(cloudNote(blue, known, all, sydney, at('02:00'))).toBe('No cumulus in view');
    expect(cloudNote(blue, known, all, sydney, at('08:30'))).toBe('No cumulus in view');
    expect(cloudNote(blue, known, all, sydney, at('09:40'))).toBe('Night: no thermals');
    expect(cloudNote(blue, known, all, sydney, at('13:00'))).toBe('Night: no thermals');
    // Cumulus off screen does not count.
    expect(cloudNote(planes(4), known, [8, 0, SIZE, SIZE], sydney, at('02:00'))).toBe('No cumulus in view');
  });
  it('claims nothing over a view without data, and a single texel with data is enough', () => {
    const outside = new Uint8Array(SIZE * SIZE).fill(STATUS_OUTSIDE), unknown = new Uint8Array(SIZE * SIZE).fill(STATUS_UNAVAILABLE);
    // prepareCloudPlanes leaves texels without data blank, as a valid blue view.
    const empty = prepareCloudPlanes(new Uint16Array(SIZE * SIZE), outside, SIZE, SIZE, OFFSET, 1);
    expect(cloudNote(empty, outside, all, sydney, at('02:00'))).toBe('');
    expect(cloudNote(empty, unknown, all, sydney, at('13:00'))).toBe('');
    const one = unknown.slice(); one[SIZE * 12 + 12] = STATUS_VALID;
    expect(cloudNote(planes(0), one, all, sydney, at('02:00'))).toBe('No cumulus in view');
    // Data only off screen.
    expect(cloudNote(planes(0), one, [0, 0, 8, 8], sydney, at('02:00'))).toBe('');
  });
});

describe('Cloud base lines channel', () => {
  const view = { liftVisible: true, peeking: false, units: 'metric', customLayer: 'surface-lcl-msl' } as unknown as ChannelView;
  /** A map that counts line uploads: each `setData` or first `addSource` is one trace on screen. */
  function fakeMap(traceMs = 0) {
    let traces = 0, source = false;
    const map = {
      traces: () => traces,
      on() {}, off() {}, getLayer: () => undefined, hasImage: () => true, addImage() {}, addLayer() {}, getStyle: () => ({ layers: [] }),
      getSource: () => source ? { setData: (data: { features: unknown[] }) => { traces++; if (data.features.length) vi.advanceTimersByTime(traceMs); } } : undefined,
      addSource: () => { source = true; traces++; vi.advanceTimersByTime(traceMs); },
      getCenter: () => ({ lat: 0, lng: 0 }), getBounds: () => ({ getWest: () => 0, getSouth: () => 0, getEast: () => 0.1, getNorth: () => 0.1 })
    };
    return map;
  }
  const grid = { kind: 'regular-latlon', width: SIZE, height: SIZE, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false } as const;
  const scene = (coarse = false) => {
    const values = new Uint16Array(SIZE * SIZE), flags = new Uint8Array(SIZE * SIZE);
    for (let i = 0; i < SIZE * SIZE; i++) { values[i] = 300 + 100 * (i % SIZE) + OFFSET; flags[i] = (CLOUD_CUMULUS << CLOUD_TIER_SHIFT) | CLOUD_LAND; }
    const mosaic = { stride: 1, originX: 0, originY: 0, width: SIZE, height: SIZE, values, flags, offset: OFFSET, scale: 1 };
    return { mosaic, layer: 'surface-lcl-msl', build: { manifest: { frames: [] } }, frame: 'f', coarse, grid, geometry } as never;
  };

  it('traces a picture at once, waits for a scrub to hold, and skips coarse stand-ins', () => {
    vi.useFakeTimers();
    try {
      const map = fakeMap();
      let shown = scene();
      const channel = new CloudBaseLinesChannel(map as never, () => shown, view, () => {});
      channel.follow();
      expect(map.traces()).toBe(1);
      shown = scene();
      vi.advanceTimersByTime(20); channel.follow();
      vi.advanceTimersByTime(20); channel.follow();
      expect(map.traces()).toBe(2);
      vi.advanceTimersByTime(150);
      expect(map.traces()).toBe(3);
      shown = scene(true);
      vi.advanceTimersByTime(500); channel.follow();
      expect(map.traces()).toBe(4);
      channel.destroy();
    } finally { vi.useRealTimers(); }
  });

  it('keeps waiting through a scrub when each trace outlasts the settle time', () => {
    vi.useFakeTimers();
    try {
      const map = fakeMap(200);
      let shown = scene();
      const channel = new CloudBaseLinesChannel(map as never, () => shown, view, () => {});
      channel.follow();
      const first = map.traces();
      for (let step = 0; step < 4; step++) { shown = scene(); vi.advanceTimersByTime(40); channel.follow(); }
      // The first step hides the lines and no step traces; the last picture traces once it holds.
      expect(map.traces()).toBe(first + 1);
      vi.advanceTimersByTime(150);
      expect(map.traces()).toBe(first + 2);
      channel.destroy();
    } finally { vi.useRealTimers(); }
  });

  it('traces a new picture at once after a pan, and detail at once after a coarse picture held', () => {
    vi.useFakeTimers();
    try {
      const map = fakeMap();
      let shown = scene();
      const channel = new CloudBaseLinesChannel(map as never, () => shown, view, () => {});
      channel.follow();
      vi.advanceTimersByTime(1000);
      channel.follow(); // a pan's moveend over the same picture
      vi.advanceTimersByTime(60);
      shown = scene(); channel.follow();
      expect(map.traces()).toBe(2);
      shown = scene(true); vi.advanceTimersByTime(1000); channel.follow();
      vi.advanceTimersByTime(1000); channel.follow(); // a state change over the same coarse picture
      vi.advanceTimersByTime(60);
      shown = scene(); channel.follow();
      expect(map.traces()).toBe(4);
      channel.destroy();
    } finally { vi.useRealTimers(); }
  });
});

