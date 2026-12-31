import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WindDataCache, type ApiClient } from '@av/client';
import { STATUS_VALID } from '@av/contracts/layers';
import {
  FIELD_CELL_BYTES,
  FIELD_TILE_SIZE,
  OVERVIEW_TERRAIN_ENCODING,
  OVERVIEW_TERRAIN_FIELD,
  WIND_FINE_TILE_SIZE,
  WIND_FRAME_LIMIT,
  WIND_HEIGHTS,
  WIND_OVERVIEW_CELLS,
  WIND_OVERVIEW_CHUNK_BYTES,
  encodeOverviewMode,
  fieldLevelOffsets,
  fieldStrides,
  liftOverviewLayout,
  liftOverviewStrides,
  toBytePlanes,
  windLayout,
  windOverviewLayout
} from '@av/contracts/wind-data';
import { call, facts, latLon, type Call, type Spot } from '@av/pilot';
import type { Hour } from '@av/air';
import { LOOSE } from '../../../../pilot/test/limits.ts';
import { blow, CLEAR, noon, slope } from '../../../../pilot/test/noon.ts';
import { answerOf } from '../../../test/mapsource.ts';
import { buildOf, CYCLE } from '../../../test/served.ts';
import { clockAt } from '../../clock.ts';
import { blank, valueOf } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import type { Runs } from '../runs/index.ts';
import type { Column } from './column.ts';
import { createHours } from './hours.ts';
import { createMapSource, type MapFrame } from './source.ts';
import type { Wind } from './winds.ts';

const BOX = [195_000, 129_000, 196_000, 130_000] as const;
const PLACE = latLon([195_400, 129_400]);
const GRID = {
  kind: 'regular-latlon',
  lon0: 6,
  lat0: 48.5,
  dx: 0.5,
  dy: -0.5,
  width: 21,
  height: 9,
  earthRadiusM: 6_371_229,
  wrapLongitude: false
} as const;
const DIGEST = '0'.repeat(64);
const callOf = (hour: Hour, spot: Spot): Call => call(facts(hour, spot), spot, LOOSE, CLEAR);
const columnOf = ({ ground, sight, cover, risks, stars }: Hour): Column => ({
  ...{ ground, sight, mid: cover.mid },
  checks: () => ({ risks, stars })
});

function overviewFixture({
  version = 6,
  ground = 1000,
  windByMode,
  corruptMode,
  cacheBudget
}: {
  readonly version?: 5 | 6;
  readonly ground?: number;
  readonly windByMode: (mode: number) => Wind;
  readonly corruptMode?: number;
  readonly cacheBudget?: number;
}) {
  const base = buildOf({ model: 'icon-eu', id: `b-v${version}`, cycle: CYCLE, hours: [12, 13], grid: GRID });
  const expiresAtMs = Date.now() + 3_600_000;
  const build = {
    ...base,
    expiresAtMs,
    manifest: {
      ...base.manifest,
      expiresAt: new Date(expiresAtMs).toISOString(),
      mapData: true,
      layers: [],
      surfaces: [
        { kind: 'native', grid: GRID, layers: [], profiles: {} },
        { kind: 'fine', grid: GRID, layers: [], profiles: {} }
      ]
    }
  };
  const wLayout = windLayout(GRID.width, GRID.height, 16, 1);
  const fLayout = windLayout(GRID.width, GRID.height, WIND_FINE_TILE_SIZE);
  const ovLayout = windOverviewLayout(GRID, 2, version);
  const terrainLevels = fieldStrides(GRID).map(stride => ({ stride }));
  const terrainCount = fieldLevelOffsets(GRID, terrainLevels).at(-1)!;
  const shard = (count: number, chunkBytes: number) => ({
    sha256: DIGEST,
    bytes: count * chunkBytes,
    indexSha256: DIGEST,
    count
  });
  const descriptorFor = (frameId: string) => ({
    version,
    frame: frameId,
    levels: 1,
    tileSize: 16,
    fineTileSize: WIND_FINE_TILE_SIZE,
    wind: [shard(wLayout.count, wLayout.chunkBytes)],
    fine: [shard(fLayout.count, fLayout.chunkBytes)],
    overview: [{ stride: 2, shards: [shard(ovLayout.count, ovLayout.chunkBytes)] }],
    lift: liftOverviewStrides(GRID).map(stride => {
      const l = liftOverviewLayout(GRID, stride);
      return { stride, shards: [shard(l.count, l.chunkBytes)] };
    }),
    fields: [
      {
        layer: OVERVIEW_TERRAIN_FIELD,
        scale: OVERVIEW_TERRAIN_ENCODING.scale,
        offset: OVERVIEW_TERRAIN_ENCODING.offset,
        levels: terrainLevels,
        shards: [shard(terrainCount, FIELD_TILE_SIZE ** 2 * FIELD_CELL_BYTES)]
      }
    ]
  });

  const chunkForMode = (mode: number): Uint8Array => {
    if (mode === corruptMode) {
      const bad = new Uint8Array(WIND_OVERVIEW_CHUNK_BYTES);
      bad[WIND_OVERVIEW_CELLS * 4] = 9;
      return bad;
    }
    const [u, v] = windByMode(mode);
    return encodeOverviewMode(
      new Float32Array(WIND_OVERVIEW_CELLS).fill(u),
      new Float32Array(WIND_OVERVIEW_CELLS).fill(v),
      new Uint8Array(WIND_OVERVIEW_CELLS).fill(STATUS_VALID)
    );
  };
  const terrainChunk = (): Uint8Array => {
    const raw = new Uint8Array(FIELD_TILE_SIZE ** 2 * FIELD_CELL_BYTES);
    const view = new DataView(raw.buffer);
    const stored = Math.round(ground * OVERVIEW_TERRAIN_ENCODING.scale) + OVERVIEW_TERRAIN_ENCODING.offset;
    for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
      view.setUint16(i * 3, stored, true);
      raw[i * 3 + 2] = STATUS_VALID;
    }
    return toBytePlanes(raw, FIELD_CELL_BYTES);
  };

  const bytesReply = (body: Uint8Array) =>
    new Response(Uint8Array.from(body), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
  const requestsLog: Array<{ readonly url: string; readonly bytes: number }> = [];
  const fetchImpl: typeof fetch = async input => {
    const url = String(input);
    requestsLog.push({ url, bytes: 0 });
    if (url.includes('/pack?')) {
      const spans = new URL(url).searchParams.get('spans')!.split(',');
      const parts: Uint8Array[] = [];
      for (const span of spans) {
        const [kind, range] = span.split(':');
        const [lo, hi = lo] = range!.split('-').map(Number);
        for (let id = lo!; id <= hi!; id++) {
          parts.push(
            kind === `field-${OVERVIEW_TERRAIN_FIELD}` ? terrainChunk() : chunkForMode(Math.floor(id / ovLayout.tiles))
          );
        }
      }
      const body = new Uint8Array(parts.reduce((sum, p) => sum + p.byteLength, 0));
      let offset = 0;
      for (const p of parts) {
        body.set(p, offset);
        offset += p.byteLength;
      }
      requestsLog[requestsLog.length - 1] = { url, bytes: body.byteLength };
      return bytesReply(body);
    }
    const frameMatch = /\/data\/(f\d+)$/.exec(url);
    if (frameMatch) {
      const body = new TextEncoder().encode(JSON.stringify(descriptorFor(frameMatch[1]!)));
      requestsLog[requestsLog.length - 1] = { url, bytes: body.byteLength };
      return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/overview-2/')) {
      const [lo, hi = lo] = url.split('/').at(-1)!.split('-').map(Number);
      const count = hi! - lo! + 1;
      const body = new Uint8Array(count * WIND_OVERVIEW_CHUNK_BYTES);
      for (let i = 0; i < count; i++) {
        body.set(chunkForMode(Math.floor((lo! + i) / ovLayout.tiles)), i * WIND_OVERVIEW_CHUNK_BYTES);
      }
      requestsLog[requestsLog.length - 1] = { url, bytes: body.byteLength };
      return bytesReply(body);
    }
    if (url.includes(`/field-${OVERVIEW_TERRAIN_FIELD}/`)) {
      const body = terrainChunk();
      requestsLog[requestsLog.length - 1] = { url, bytes: body.byteLength };
      return bytesReply(body);
    }
    return new Response(null, { status: 404 });
  };

  const cache = new WindDataCache(cacheBudget);
  const requests = new RequestCache();
  const maps = createMapSource({
    api: {} as ApiClient,
    requests,
    runs: {} as Runs,
    clockOf: () => clockAt('Europe/Vienna', CYCLE),
    source: { baseUrl: 'https://api.test', cache, fetchImpl },
    missedTiles: () => 0
  });
  const at = CYCLE + 12 * 3_600_000;
  const frame = {
    name: `noon-v${version}`,
    at,
    moment: { now: { id: 'f12', at, shown: true }, next: { id: 'f12', at, shown: true } },
    run: { build, model: 'icon-eu', isStored: false, isWithdrawn: () => false }
  } as unknown as MapFrame;
  return { maps, cache, requests, frame, requestsLog };
}

describe('encoded overview tiles, validation and cache recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([5, 6] as const)(
    'reads mode 5 in one contiguous span on v%i overview tiles and detects the 24 km/h lee wind',
    async version => {
      const ne10 = blow(45, 10);
      const sw16 = blow(225, 16);
      const sw24 = blow(225, 24);
      const windByMode = (mode: number): Wind => {
        if (mode === 5) return [sw24.u, sw24.v];
        if (mode === 4 || mode === 6) return [sw16.u, sw16.v];
        return [ne10.u, ne10.v];
      };
      const { maps, cache, frame, requestsLog } = overviewFixture({ version, ground: 1000, windByMode });
      const detail = noon({ from: 45, speed: 10, ground: 1000 });
      const spot = slope({ lat: PLACE.lat, lon: PLACE.lon, alt: 1000 });
      const hours = createHours(maps, () => ({ at: () => columnOf(detail), lack: null }));
      const reading = await answerOf(() => hours({ box: BOX, step: 4000, frame, places: [spot], repeat() {} }));
      expect(reading).toMatchObject({ state: 'ready' });
      const hour = valueOf(reading)!(spot)!;

      const spanReq = requestsLog.find(({ url }) => url.endsWith('/overview-2/1-9'));
      expect(spanReq?.bytes).toBe(9 * WIND_OVERVIEW_CHUNK_BYTES);
      expect(hour.levels.map(({ z }) => z)).toEqual(WIND_HEIGHTS.slice(0, -1).map(h => 1000 + h));
      expect(facts(hour, spot).aloft!.speed * 3.6).toBeCloseTo(23.98, 1);
      expect(callOf(hour, spot)).toMatchObject({ verdict: 'no', reason: 'lee' });
      expect(cache.allocatedBytes).toBeGreaterThanOrEqual(10 * WIND_OVERVIEW_CHUNK_BYTES);
    }
  );

  it('rejects an invalid 750 m overview chunk cleanly without leaking cache bytes', async () => {
    const ne10 = blow(45, 10);
    const { maps, cache, frame } = overviewFixture({
      version: 6,
      windByMode: () => [ne10.u, ne10.v],
      corruptMode: 5
    });
    const spot = slope({ lat: PLACE.lat, lon: PLACE.lon, alt: 1000 });
    const hours = createHours(maps, () => ({ at: () => null, lack: null }));
    const reading = await answerOf(() => hours({ box: BOX, step: 4000, frame, places: [spot], repeat() {} }));
    expect(reading).toEqual(blank('failed'));
    cache.evictUnreferenced();
    expect(cache.allocatedBytes).toBe(0);
  });

  it('recovers from a constrained cache via withRoom eviction and fails cleanly when budget cannot fit 10 modes', async () => {
    const sw24 = blow(225, 24);
    const ne10 = blow(45, 10);
    /* Fits one 10-mode stack + terrain (~65 KiB + fetch headroom), not two frames' stacks (~130 KiB) */
    const { maps, cache, requests, frame } = overviewFixture({
      version: 6,
      windByMode: mode => (mode === 5 ? [sw24.u, sw24.v] : [ne10.u, ne10.v]),
      cacheBudget: 112 * 1024
    });
    const spot = slope({ lat: PLACE.lat, lon: PLACE.lon, alt: 1000 });
    const detail = noon({ from: 45, speed: 10, ground: 1000 });
    const hours = createHours(maps, () => ({ at: () => columnOf(detail), lack: null }));

    const clearHidden = vi.spyOn(requests, 'clearHidden');
    const otherFrame = {
      ...frame,
      name: 'other',
      moment: { now: { ...frame.moment.now, id: 'f13' }, next: { ...frame.moment.next, id: 'f13' } }
    };
    await answerOf(() => hours({ box: BOX, step: 4000, frame: otherFrame, places: [spot], repeat() {} }));
    await vi.advanceTimersByTimeAsync(3000);
    requests.beginDraw();

    const recovered = await answerOf(() => hours({ box: BOX, step: 4000, frame, places: [spot], repeat() {} }));
    expect(clearHidden).toHaveBeenCalledTimes(1);
    expect(callOf(valueOf(recovered)!(spot)!, spot)).toMatchObject({ verdict: 'no', reason: 'lee' });

    /* Budget smaller than 10 overview modes + descriptor (fits 9 modes, not 10): fails cleanly */
    const tight = overviewFixture({
      version: 6,
      windByMode: mode => (mode === 5 ? [sw24.u, sw24.v] : [ne10.u, ne10.v]),
      cacheBudget: WIND_FRAME_LIMIT + 9 * WIND_OVERVIEW_CHUNK_BYTES
    });
    const tightHours = createHours(tight.maps, () => ({ at: () => columnOf(detail), lack: null }));
    const failed = await answerOf(() =>
      tightHours({ box: BOX, step: 4000, frame: tight.frame, places: [spot], repeat() {} })
    );
    expect(failed).toEqual(blank('failed'));
    tight.cache.evictUnreferenced();
    expect(tight.cache.allocatedBytes).toBe(0);
    cache.clear();
  });
});
