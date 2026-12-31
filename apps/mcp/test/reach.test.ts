import { deflateRawSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { InvalidApiResponseError } from '@av/client';
import {
  encodeXcBearing, encodeXcTile, XC_CELL_COVERED, XC_CELL_LAND, XC_DETAIL_ZOOM, XC_FRAME_DAYLIGHT,
  XC_FRAME_HAZARD, XC_FRAME_UNAVAILABLE, XC_POLARS, xcTileAddr, xcTileBounds, type XcTile
} from '@av/contracts/xc-file';
import { fixtureBuild } from '~tests/forecast-fixture';
import { readReach } from '../src/reach.ts';
import { utcMinute } from '../src/hours.ts';
import { LaunchClient } from '../src/upstream.ts';

const build = fixtureBuild({ model: 'gfs' }), { model, buildId, frames } = build.manifest;
const input = { lat: 46, lon: 8, timeZone: 'Europe/Zurich', frame: 'f012', shape: 'open', wing: 'hang-glider', window: 'day' } as const;
const addr = xcTileAddr(input.lat, input.lon), z = XC_DETAIL_ZOOM, x = addr >> 8, y = addr & 255;
const options = { appOrigin: 'https://windmark.app', signal: new AbortController().signal, now: () => Date.UTC(2026, 9, 30, 13) };

function response(overrides: Partial<XcTile> = {}) {
  const values = (numbers: number[]) => Uint8Array.from(numbers.flatMap(n => [n, n, n, n]));
  const data = deflateRawSync(encodeXcTile({
    model, buildId, z, x, y, columns: 2, rows: 2, bounds: xcTileBounds(z, x, y),
    polars: XC_POLARS, frames: frames.map(f => f.id), activeFrames: [1, 2, 3, 4],
    cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
    frameFlags: values([1, 1 | XC_FRAME_HAZARD, 1, 1 | XC_FRAME_UNAVAILABLE]),
    openCodes: XC_POLARS.map((_, i) => values([0, 0, 70 + i, 0])),
    closedCodes: XC_POLARS.map((_, i) => values([0, 0, 50 + i, 0])),
    dirCodes: XC_POLARS.map(() => values([0, 0, encodeXcBearing(90), 0])),
    ...overrides
  }));
  return new Response(new Uint8Array(data));
}
const missing = (title: string) => new Response(JSON.stringify({ title }), { status: 404 });
const api = (fetchImpl: typeof fetch) => new LaunchClient({ baseUrl: 'https://api.test', fetchImpl, now: options.now });

it('keeps civil-day peak time, wing, bearing, hazards and missing hours together', async () => {
  const client = api(async () => response());
  expect(await readReach(client, build, input, options)).toEqual({
    status: 'valid', distance_km: 73, bearing_deg: 90, peak_utc: frames[3]!.validTime, peak_local: '13:00', past_peak: true,
    hazard_hours_utc: [utcMinute(Date.parse(frames[2]!.validTime))], hazard_hours_local: ['2026-10-30T10:00'],
    unread_hours_utc: [utcMinute(Date.parse(frames[4]!.validTime))], unread_hours_local: ['2026-10-30T16:00'], partial_day: true
  });
  const hour = { ...input, window: 'hour' } as const;
  expect(await readReach(client, build, { ...hour, shape: 'triangle', wing: 'pg-club' }, options)).toEqual({ status: 'valid', distance_km: 50 });
  expect(await readReach(client, build, { ...hour, frame: 'f006' }, options)).toEqual({ status: 'valid', distance_km: 0 });
  const far = api(async () => response({ closedCodes: XC_POLARS.map(() => new Uint8Array(16).fill(255)) }));
  expect(await readReach(far, build, { ...hour, shape: 'triangle' }, options)).toEqual({ status: 'valid', distance_km: 540, at_least: true });
  expect(await readReach(client, build, { ...hour, frame: 'f003' }, options)).toEqual({ status: 'night' });
  expect(await readReach(client, build, { ...hour, frame: 'f009' }, options)).toEqual({ status: 'hazard' });
  expect(await readReach(client, build, { ...hour, frame: 'f015' }, options)).toEqual({ status: 'unavailable' });
});

it('retains the partial civil peak when the linked map lacks an afternoon', async () => {
  const morning = fixtureBuild({ model, frames: frames.slice(0, 3) });
  const values = (code: number) => XC_POLARS.map(() => new Uint8Array(4).fill(code));
  let reads = 0;
  const client = api(async () => {
    reads++;
    return response({ frames: morning.manifest.frames.map(f => f.id), activeFrames: [2],
      frameFlags: new Uint8Array(4).fill(XC_FRAME_DAYLIGHT), openCodes: values(70), closedCodes: values(50),
      dirCodes: values(encodeXcBearing(90)) });
  });
  expect(await readReach(client, morning, { ...input, frame: 'f009' }, options)).toMatchObject({
    status: 'valid', distance_km: 70, partial_day: true, peak_utc: frames[2]!.validTime,
    linked_map: { status: 'unavailable' }
  });
  expect(reads).toBe(1);
});

it('distinguishes a later peak across civil midnight on the linked solar day', async () => {
  const client = api(async () => response({ activeFrames: [1, 2, 3, 7], frameFlags: new Uint8Array(16).fill(XC_FRAME_DAYLIGHT),
    openCodes: XC_POLARS.map(() => new Uint8Array(16).fill(60).fill(80, 12)) }));
  expect(await readReach(client, build, input, options)).toMatchObject({
    status: 'valid', distance_km: 60, peak_utc: frames[1]!.validTime, past_peak: true,
    linked_map: { status: 'valid', distance_km: 80, peak_utc: frames[7]!.validTime,
      peak_date: '2026-10-31', peak_local: '01:00', past_peak: false }
  });
});

it('reads an overview only for a missing detail tile, and rejects frame drift', async () => {
  const calls: string[] = [];
  const client = api(async url => {
    calls.push(String(url));
    return calls.length === 1 ? missing('no-xc') : response({ z: 0, x: 0, y: 0, detailTiles: [addr], frameFlags: new Uint8Array(16).fill(XC_FRAME_DAYLIGHT) });
  });
  expect(await readReach(client, build, input, options)).toMatchObject({ status: 'valid', distance_km: 73, approximate: true, partial_day: false });
  expect(calls.map(url => url.split('/xc/')[1])).toEqual([z + '/' + x + '/' + y, '0/0/0']);
  expect(await readReach(api(async () => missing('xc-not-ready')), build, input, options)).toEqual({ status: 'not_ready' });
  expect(await readReach(api(async () => missing('no-xc')), build, input, options)).toEqual({ status: 'outside' });
  expect(await readReach(api(async () => response({ cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED) })), build, input, options)).toEqual({ status: 'water' });
  const mismatch = api(async () => response({ frames: frames.map(f => f.id).reverse() }));
  await expect(readReach(mismatch, build, input, options)).rejects.toThrow(InvalidApiResponseError);
});
