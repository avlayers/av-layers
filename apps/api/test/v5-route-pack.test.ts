import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { multiPointSampleResponseSchema, type LayerId } from '@av/contracts';
import { decodeRoutePack, ROUTE_LAYERS, type RoutePack } from '@av/contracts/route-pack';
import { routePackReads, routePackValues, routeSampleValues, type PinnedBuild } from '@av/client';
import { serveSamples } from '../src/sample';
import { serveRoutePack } from '../src/route-pack';
import { NOW, createV5Fixture } from './v5-fixture';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const native = ROUTE_LAYERS.filter(layer => !layer.startsWith('usable-lift')) as LayerId[];
// Smooth fields over the grid; star-rating-reason stays a small integer code.
const nativeValue = (layer: LayerId, frame: number, x: number, y: number) => layer === 'star-rating-reason' ? (x + y) % 5 : layer === 'star-rating' ? (x % 5) + 0.5 : 100 * frame + 3 * x - 2 * y + native.indexOf(layer);
const fixture = () => createV5Fixture({ nativeLayers: native, nativeValue });
const ctx = { waitUntil() {}, responseCacheEnabled: false };

async function pack(f: ReturnType<typeof fixture>, block: string, frames = 0): Promise<Response> {
  const url = new URL(`https://api.test/v1/models/gfs/runs/${f.buildId}/route-pack?block=${block}&frames=${frames}`);
  return serveRoutePack(new Request(url), f.bucket, ctx, f.manifest, url);
}

async function samples(f: ReturnType<typeof fixture>, points: readonly { lat: number; lon: number }[], frame: string) {
  const url = new URL(`https://api.test/v1/models/gfs/runs/${f.buildId}/samples?points=${points.map(p => `${p.lat},${p.lon}`).join(';')}&frame=${frame}&layers=${ROUTE_LAYERS.join(',')}`);
  const response = await serveSamples(new Request(url), f.bucket, ctx, f.manifest, url);
  return multiPointSampleResponseSchema.parse(await response.json()).points.map(({ sample }) => routeSampleValues(sample.frames[0]!));
}

describe('route packs', () => {
  it('match /samples at lattice points and interpolate smooth layers between them', async () => {
    const f = fixture(), build: PinnedBuild = { manifest: f.manifest, templates: {}, expiresAtMs: Date.parse(f.manifest.expiresAt) };
    const frame = f.manifest.frames[1]!.id;
    // Lattice points (11.25° apart) and points between them, inside the fine surface's band and outside it.
    const points = [{ lat: 9, lon: -168.75 }, { lat: 1, lon: 22.5 }, { lat: 8.5, lon: -160 }, { lat: 4.25, lon: 30.1 }, { lat: 0.4, lon: 100.3 }];
    const { reads, packs } = routePackReads(build, points.map(point => ({ ...point, frame })));
    const loaded = new Map<string, RoutePack>();
    for (const { key, block, chunk } of packs) {
      const response = await pack(f, block.join(','), chunk);
      expect(response.status).toBe(200);
      loaded.set(key, decodeRoutePack(new Uint8Array(await response.arrayBuffer())));
    }
    const fromPacks = reads.map(read => routePackValues(read, loaded)), served = await samples(f, points, frame);
    fromPacks.forEach((value, i) => {
      const truth = served[i]!;
      expect(value).not.toBeNull();
      expect(value!.covered).toBe(truth.covered);
      expect(value!.hazard).toBe(truth.hazard);
      expect(value!.windMps).toBeCloseTo(truth.windMps!, 1);
      expect(value!.lclM).toBeCloseTo(truth.lclM!, 1);
      if (i < 2) expect(value).toEqual({ ...truth, windMps: value!.windMps, windFromDeg: value!.windFromDeg, liftMslM: value!.liftMslM, liftAglM: value!.liftAglM, lclM: value!.lclM, wStarMps: value!.wStarMps, climbMps: value!.climbMps, thermalTopM: value!.thermalTopM, cloudBaseM: value!.cloudBaseM });
    });
  });

  it('reads nothing for a frame past the run or a point off the grid', () => {
    const f = fixture(), build: PinnedBuild = { manifest: f.manifest, templates: {}, expiresAtMs: Date.parse(f.manifest.expiresAt) };
    const { reads, packs } = routePackReads(build, [{ lat: 9, lon: 0, frame: null }, { lat: 60, lon: 0, frame: f.manifest.frames[0]!.id }]);
    expect(reads).toEqual([null, null]);
    expect(packs).toEqual([]);
  });

  it('rejects blocks outside the lattice and frames past the run', async () => {
    const f = fixture();
    await expect(pack(f, '9,0')).rejects.toMatchObject({ status: 400 });
    await expect(pack(f, '0,0', 5)).rejects.toMatchObject({ status: 400 });
    await expect(pack(f, '0')).rejects.toMatchObject({ status: 400 });
  });
});
