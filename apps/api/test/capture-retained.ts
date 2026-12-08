/** Capture frozen publications in a historical checkout; RETAINED_DEST receives gzip files, PMTILES_BIN names its pinned tool. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { it, expect, vi } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { decodeRoutePack } from '@av/contracts/route-pack';
import { encodeWebp } from '../../batch/src/webp';
import { attachNativeProfiles, createV5Fixture, NOW } from './v5-fixture';

it('captures prior-writer bytes', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW);
  const sourceRevision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const destination = process.env.RETAINED_DEST!;
  mkdirSync(destination, { recursive: true });
  for (const model of ['gfs', 'icon', 'hrdps']) {
    const product = getProduct(model)!;
    const f = attachNativeProfiles(createV5Fixture({ product, framePrefix: 'f', coveredTile: true,
      nativeValue: layer => ({ 'star-rating': 3.5, 'star-rating-reason': 12, 'thermal-velocity': 2, 'thermal-top-msl': 1600,
        'surface-lcl-msl': 1300, 'sfc-temp-c': 20, 'sfc-dewpoint-c': 10, 'wind-10m-u': 3, 'wind-10m-v': 4,
        'wind-gust-10m': 8, 'bl-mean-wind-u': 2, 'bl-mean-wind-v': 1, 'cape-jkg': 100, 'precip-rate': 0 } as Record<string, number>)[layer] ?? 0 }));
    const pixels = new Uint8Array(256 * 256 * 4);
    for (let i = 0; i < pixels.length; i += 4) pixels.set([203, 91, 46, 255], i);
    const tile = await encodeWebp(pixels, 256, 256), root = mkdtempSync(join(tmpdir(), 'retained-tile-'));
    const dbPath = join(root, 'tile.mbtiles'), archivePath = join(root, 'tile.pmtiles'), db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);');
    const metadata = db.prepare('INSERT INTO metadata VALUES (?, ?)');
    for (const [key, value] of Object.entries({ name: 'retained', format: 'webp', minzoom: '0', maxzoom: '0' })) metadata.run(key, value);
    db.prepare('INSERT INTO tiles VALUES (0, 0, 0, ?)').run(tile); db.close();
    execFileSync(process.env.PMTILES_BIN!, ['convert', dbPath, archivePath], { stdio: 'pipe' });
    const artifact = f.manifest.artifacts.find(a => a.layer === 'usable-lift-msl' && a.frame === 'f001')!;
    const archive = readFileSync(archivePath); rmSync(root, { recursive: true, force: true }); artifact.tilesSha256 = createHash('sha256').update(archive).digest('hex');
    f.objects.set(artifact.tilesKey, archive);
    const originalGet = f.get.getMockImplementation()!;
    f.get.mockImplementation(async (key, options) => {
      if (key !== artifact.tilesKey) return originalGet(key, options);
      const offset = options?.range?.offset ?? 0, bytes = archive.subarray(offset, offset + (options?.range?.length ?? archive.length));
      return { size: archive.length, etag: artifact.tilesSha256, customMetadata: { sha256: artifact.tilesSha256 },
        body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }) } as never;
    });
    f.objects.set(`builds/${model}/${f.buildId}/manifest.json`, new TextEncoder().encode(JSON.stringify(f.manifest)));
    const prefix = `/v1/models/${model}/runs/${f.buildId}`;
    const paths = { manifest: prefix, sample: `${prefix}/sample?lat=9&lon=-180&frame=f001&layers=usable-lift-msl,usable-lift-agl,star-rating,star-rating-reason`,
      profile: `${prefix}/profile?lat=9&lon=-180&frame=f001`, tile: `/tiles/${model}/${f.buildId}/usable-lift-msl/f001/0/0/0.webp`,
      route: `${prefix}/route-pack?block=0,1&day=0` };
    const responses: Record<string, { path: string; bytes: string }> = {};
    for (const [kind, path] of Object.entries(paths)) {
      const response = await f.request(path); expect(response.status, `${model} ${path} ${await response.clone().text()}`).toBe(200);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (kind === 'route') expect(decodeRoutePack(bytes).frames.length).toBeGreaterThan(0);
      responses[kind] = { path, bytes: Buffer.from(bytes).toString('base64') };
    }
    const { grid, bounds, coverageId, coverageDescription, maxNativeZoom, supportHaloCells, terrainSubdivisionFactor } = f.product;
    const corpus = { sourceRevision, model, now: NOW, product: { grid, bounds, coverageId, coverageDescription, maxNativeZoom, supportHaloCells, terrainSubdivisionFactor },
      objects: [...f.objects].map(([key, bytes]) => [key, Buffer.from(bytes).toString('base64')]), shardSha: [...f.shardSha], responses };
    const name = `${sourceRevision.slice(0, 8)}-${model}.json.gz`;
    writeFileSync(join(destination, name), gzipSync(JSON.stringify(corpus), { level: 9 }));
    console.log(name);
  }
  vi.useRealTimers();
}, 30000);
