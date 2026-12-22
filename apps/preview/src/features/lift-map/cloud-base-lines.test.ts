import { describe, expect, it } from 'vitest';
import type { ChannelView } from '../../channels/channel';
import { CLOUD_CUMULUS, CLOUD_LAND, CLOUD_TIER_SHIFT } from '@av/contracts/wind-data';
import { STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { CloudBaseLinesChannel, cloudNote } from './cloud-base-lines';
import { prepareCloudPlanes } from './cloud-base-prep';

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

describe('Cloud base note channel', () => {
  const view = { liftVisible: true, peeking: false, units: 'metric', customLayer: 'surface-lcl-msl' } as unknown as ChannelView;
  const grid = { kind: 'regular-latlon', width: SIZE, height: SIZE, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false } as const;
  const fakeMap = {
    on() {}, off() {},
    getCenter: () => ({ lat: -33.9, lng: 151.2 }),
    getBounds: () => ({ getWest: () => 0, getSouth: () => 0, getEast: () => SIZE, getNorth: () => SIZE })
  };
  const scene = (drawnColumns: number, validTime = '2026-01-15T02:00:00Z') => {
    const values = new Uint16Array(SIZE * SIZE), flags = new Uint8Array(SIZE * SIZE);
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      values[y * SIZE + x] = 300 + 100 * x + OFFSET;
      flags[y * SIZE + x] = (x < drawnColumns ? CLOUD_CUMULUS << CLOUD_TIER_SHIFT : 0) | CLOUD_LAND;
    }
    const mosaic = { stride: 1, originX: 0, originY: 0, width: SIZE, height: SIZE, values, flags, offset: OFFSET, scale: 1 };
    return { mosaic, layer: 'surface-lcl-msl', build: { manifest: { frames: [{ id: 'f', validTime }] } }, frame: 'f', coarse: false, grid } as never;
  };

  it('reports the empty-view note when blue sky covers the view and clears it once cumulus appears', () => {
    const notes: string[] = [];
    let shown = scene(0);
    const channel = new CloudBaseLinesChannel(fakeMap as never, () => shown, view, note => notes.push(note));
    channel.follow();
    expect(notes).toEqual(['No cumulus in view']);
    shown = scene(SIZE);
    channel.follow();
    expect(notes).toEqual(['No cumulus in view', '']);
    channel.destroy();
  });
});
