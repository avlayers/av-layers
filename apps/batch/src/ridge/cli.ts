import { createHash } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { inflateRawSync } from 'node:zlib';
import * as z from 'zod';
import { MAX_TILE_BYTES, ridgeZoom } from '@av/contracts/format';
import { runConcurrent } from '../concurrent.js';
import { writeImmutable } from '../immutable-upload.js';
import { readLocalFile, sha256, writeFileAtomic } from '../local-file.js';
import { r2Storage, type ObjectStorage } from '../storage.js';
import { loadWranglerConfig } from '../../../../scripts/operations.js';

const TILE = /^10\/(0|[1-9][0-9]{0,2}|10[01][0-9]|102[0-3])\/(0|[1-9][0-9]{0,2}|10[01][0-9]|102[0-3])\.ridge$/;
const CONCURRENCY = 32;
const contentType = 'application/octet-stream';
const side = 1 << 11;
const coordinate = z.number().int().min(0).max(side - 1);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const summary = z.object({
  build: z.string(), shard: z.number().int().nonnegative(), shards: z.number().int().positive(),
  stored: z.array(z.tuple([coordinate, coordinate, z.number().int().min(65).max(MAX_TILE_BYTES), digest]))
});
const release = z.object({
  build: z.string(), bucket: z.string(), sha256: digest, objects: z.number().int().positive(),
  bytes: z.number().int().positive(), omitted: z.number().int().nonnegative()
});

/** Upload one shard under terrain/ridge/<build>/ or seal a complete build with its manifest. */
export async function runRidge(args = process.argv.slice(2), environment: NodeJS.ProcessEnv = process.env): Promise<void> {
  const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true,
    options: { build: { type: 'string' }, dir: { type: 'string' }, shard: { type: 'string' }, manifest: { type: 'boolean' } } });
  const { build, dir, shard, manifest } = values;
  if (positionals.join() !== 'upload' || !dir || !build) throw new Error('Usage: pnpm ridge upload --build ID --dir DIR [--shard N | --manifest]');
  const zoom = ridgeZoom(build);
  if (!zoom) throw new Error(`Invalid ridge build id: ${build}`);
  if (zoom === 11 && !manifest) {
    if (!/^(0|[1-9]\d*)$/.test(shard ?? '') || !Number.isSafeInteger(Number(shard))) throw new Error('Expected --shard N for ridge-v3');
  } else if (shard !== undefined) throw new Error('Use --shard N only for ridge-v3 tile uploads');
  const files = zoom === 10 && !manifest ? await baseTiles(dir) : [];
  const env = { ...environment };
  if (!env.R2_BUCKET && (env.TARGET_ENV === 'staging' || env.TARGET_ENV === 'production')) env.R2_BUCKET = loadWranglerConfig()[env.TARGET_ENV].bucket;
  const store = r2Storage(env), prefix = `terrain/ridge/${build}/`, key = prefix + 'manifest.bin';
  if ((!manifest || zoom === 11) && await store.head(key)) throw new Error(`${build} is published; its tiles are final`);
  let objects = files.length, bytes = 0;
  if (manifest) {
    const body = await readLocalFile(join(dir, 'manifest.bin'), MAX_TILE_BYTES);
    if (body.toString('utf8', 0, 4) !== 'AVRM' || body[4] !== 1 || !belongsTo(body, build, zoom)) throw new Error(`manifest.bin does not belong to ${build}`);
    const expectedSha256 = zoom === 11 ? await validateManifest(dir, body, build, env.R2_BUCKET!) : undefined;
    await writeImmutable(store, key, body, { contentType, expectedSha256 });
    objects = 1;
    bytes = body.length;
  } else if (zoom === 11) {
    ({ objects, bytes } = await uploadShard(store, prefix, dir, build, env.R2_BUCKET!, Number(shard)));
  } else {
    // A rerun of a v2 shard on other hardware can round a few codes differently.
    await runConcurrent(files, CONCURRENCY, async name => {
      const body = await readFile(join(dir, name));
      bytes += body.length;
      await store.put(prefix + name, body, {}, contentType, createHash('md5').update(body).digest('base64'));
    });
  }
  console.log(JSON.stringify({ event: 'ridge-upload', build, objects, bytes }));
}

function belongsTo(body: Buffer, build: string, zoom: number) {
  return body.toString('utf8', 5, 13) === build.slice(0, 8) && body.toString('hex', 13, 17) === build.slice(9, 17) && body[17] === zoom;
}

async function baseTiles(dir: string): Promise<string[]> {
  const names = (await readdir(join(dir, '10'), { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'));
  const bad = names.find(name => !TILE.test(name));
  if (bad) throw new Error(`Unexpected file in ridge build: ${bad}`);
  if (!names.length) throw new Error(`No ridge tiles under ${dir}/10`);
  return names.sort();
}

async function detailFiles(dir: string, build: string, shard: number) {
  const name = `shard-${shard}.json`;
  const data = await readLocalFile(join(dir, name), 16 << 20);
  const { build: id, shard: index, shards, stored } = summary.parse(JSON.parse(data.toString()));
  if (id !== build || index !== shard || index >= shards) throw new Error(`Invalid shard identity: ${name}`);
  const files = stored.map(([x, y, size, expectedSha256]) => ({ path: `11/${x}/${y}.ridge`, x, y, size, expectedSha256 }));
  const expected = new Set([name, ...files.map(file => file.path)]);
  if (expected.size !== files.length + 1) throw new Error(`Duplicate tile in ${name}`);
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const path = relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/');
    if (entry.isDirectory() && /^11(\/\d+)?$/.test(path)) continue;
    if (!entry.isFile() || !expected.delete(path)) throw new Error(`Unexpected file in ridge build: ${path}`);
  }
  if (expected.size) throw new Error(`Missing file in ridge build: ${expected.values().next().value}`);
  return { files, shards, hash: sha256(data) };
}

async function uploadShard(store: ObjectStorage, prefix: string, dir: string, build: string, bucket: string, shard: number) {
  const receipt = join(dir, `receipt-${shard}.json`);
  await rm(receipt, { force: true });
  const { files, shards, hash } = await detailFiles(dir, build, shard);
  let bytes = 0;
  await runConcurrent(files, CONCURRENCY, async ({ path, x, y, size, expectedSha256 }) => {
    const body = await readLocalFile(join(dir, path), MAX_TILE_BYTES, size);
    if (body.toString('utf8', 0, 4) !== 'AVRG' || body[4] !== 3 || !belongsTo(body, build, 11) || body.readUInt16LE(18) !== x || body.readUInt16LE(20) !== y
      || body[22] !== 2 || body.readUInt16LE(23) !== 100 || body.subarray(25, 64).some(Boolean)) throw new Error(`Invalid AVRG 3 header: ${path}`);
    inflate(body.subarray(64), 2 * 512 ** 2);
    const uploaded = await writeImmutable(store, prefix + path, body, { contentType, expectedSha256, requireDigestMetadata: true });
    bytes += uploaded.bytes;
  });
  const result = { build, bucket, shard, shards, objects: files.length, bytes, sha256: hash };
  await writeFileAtomic(receipt, JSON.stringify(result));
  return result;
}

function inflate(raw: Buffer, size: number) {
  // Node's info option exposes consumed input length so a second stream cannot trail the first.
  const { buffer, engine } = inflateRawSync(raw, { info: true, maxOutputLength: size }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
  if (engine.bytesWritten !== raw.length || buffer.length !== size) throw new Error('Invalid ridge deflate length');
  return buffer;
}

async function validateManifest(dir: string, body: Buffer, build: string, bucket: string) {
  const proof = release.parse(JSON.parse((await readLocalFile(join(dir, 'manifest.json'), MAX_TILE_BYTES)).toString()));
  if (proof.build !== build || proof.bucket !== bucket || proof.bytes < 65 * proof.objects || proof.bytes > MAX_TILE_BYTES * proof.objects
    || body.length <= 32 || body.readUInt16LE(18) !== side || body.subarray(28, 32).some(Boolean)) throw new Error('Invalid ridge release');
  const half = side ** 2 / 8, bits = inflate(body.subarray(32), 2 * half);
  let built = 0, stored = 0;
  for (let i = 0; i < half; i++) {
    if (bits[i + half] & ~bits[i]) throw new Error('Stored ridge tile outside built mask');
    for (let n = bits[i]; n; n &= n - 1) built++;
    for (let n = bits[i + half]; n; n &= n - 1) stored++;
  }
  if (built !== body.readUInt32LE(20) || stored !== body.readUInt32LE(24) || stored !== proof.objects || built - stored !== proof.omitted) {
    throw new Error('Invalid ridge manifest counts');
  }
  return proof.sha256;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runRidge().catch(error => { console.error(error); process.exitCode = 1; });
}
