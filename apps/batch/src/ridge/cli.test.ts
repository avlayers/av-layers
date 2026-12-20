import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { beforeEach, expect, it, vi } from 'vitest';
import { MemoryStorage } from '~tests/memory-storage';
import { useTempDirs } from '~tests/temp-dirs';
import { sha256 } from '../local-file.js';
import { r2Storage } from '../storage.js';
import { runRidge } from './cli.js';

vi.mock('../storage.js', () => ({ r2Storage: vi.fn() }));
const temp = useTempDirs();
let store: MemoryStorage;
beforeEach(() => {
  store = new MemoryStorage();
  vi.mocked(r2Storage).mockReturnValue(store);
});

const build = 'ridge-v2-fa356a37-20261218T2316Z';
it('refuses a bad build id, a stray file, an empty build or another build\'s manifest before any storage write', async () => {
  const dir = await temp.dir();
  await expect(runRidge(['upload', '--build', 'latest', '--dir', dir])).rejects.toThrow('Invalid ridge build id');
  await mkdir(join(dir, '10', '3'), { recursive: true });
  await expect(runRidge(['upload', '--build', build, '--dir', dir])).rejects.toThrow('No ridge tiles');
  await writeFile(join(dir, '10', '3', '07.ridge'), 'x');
  await expect(runRidge(['upload', '--build', build, '--dir', dir])).rejects.toThrow('Unexpected file in ridge build: 10/3/07.ridge');
  await writeFile(join(dir, 'manifest.bin'), Buffer.concat([Buffer.from('AVRM'), Buffer.alloc(9), Buffer.from('00000000', 'hex')]));
  await expect(runRidge(['upload', '--build', build, '--dir', dir, '--manifest'])).rejects.toThrow(`manifest.bin does not belong to ${build}`);
  expect(store.objects.size).toBe(0);
});

const detail = 'ridge-v3-fa356a37-20261220T000001Z', bucket = 'staging', prefix = `terrain/ridge/${detail}/`;
const tile = await readFile(new URL('./detail.ridge', import.meta.url));
const path = '11/576/784.ridge', key = prefix + path;
const record = (data: Buffer) => [576, 784, data.length, sha256(data)];
const upload = (dir: string, ...flags: string[]) => runRidge(['upload', '--build', detail, '--dir', dir, ...flags], { R2_BUCKET: bucket });

async function shard(body: Buffer | null = tile, changes = {}) {
  const dir = await temp.dir();
  if (body) {
    await mkdir(join(dir, '11', '576'), { recursive: true });
    await writeFile(join(dir, path), body);
  }
  const summary = JSON.stringify({ build: detail, shard: 0, shards: 1, stored: body ? [record(body)] : [], ...changes });
  await writeFile(join(dir, 'shard-0.json'), summary);
  return { dir, send: () => upload(dir, '--shard', '0'), receipt: () => readFile(join(dir, 'receipt-0.json'), 'utf8').then(JSON.parse), summary };
}

function manifest(stored = 1) {
  const header = Buffer.alloc(32), masks = Buffer.alloc(1 << 20), at = (784 * 2048 + 576) >> 3;
  header.write('AVRM');
  header[4] = 1;
  tile.copy(header, 5, 5, 18);
  header.writeUInt16LE(2048, 18);
  header.writeUInt32LE(4, 20);
  header.writeUInt32LE(1, 24);
  masks[at] = masks[at + 256] = 3;
  masks[at + masks.length / 2] = stored;
  return Buffer.concat([header, deflateRawSync(masks)]);
}

async function seal(body: Buffer, changes = {}) {
  const dir = await temp.dir();
  const proof = { build: detail, bucket, objects: 1, bytes: tile.length, omitted: 3, sha256: sha256(body), ...changes };
  await writeFile(join(dir, 'manifest.bin'), body);
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(proof));
  await upload(dir, '--manifest');
}

it('keeps v2 retries independent and blocks a v3 manifest with the same pin', async () => {
  const dir = await temp.dir(), args = ['upload', '--build', build, '--dir', dir];
  const file = '10/100/368.ridge', base = await readFile(new URL('./golden.ridge', import.meta.url));
  await mkdir(join(dir, '10', '100'), { recursive: true });
  await writeFile(join(dir, file), base);
  await runRidge(args);
  await runRidge(args);
  expect(store.checksums).toHaveLength(2);
  expect(store.bytes(`terrain/ridge/${build}/${file}`)).toEqual(base);
  await writeFile(join(dir, 'manifest.bin'), manifest());
  await expect(runRidge([...args, '--manifest'])).rejects.toThrow('does not belong');
});

it('uploads the Python z11 tile, records the exact summary and refuses writes after sealing', async () => {
  const { send, receipt, summary } = await shard();
  await send();
  expect(store.bytes(key)).toEqual(tile);
  expect(await receipt()).toEqual({ build: detail, bucket, shard: 0, shards: 1, objects: 1, bytes: tile.length, sha256: sha256(summary) });
  await send();
  expect(store.checksums).toHaveLength(1);
  const body = manifest();
  await seal(body);
  expect(store.bytes(prefix + 'manifest.bin')).toEqual(body);
  await expect(send()).rejects.toThrow('published');
  await expect(seal(body)).rejects.toThrow('published');
});

it('requires a shard even for an explicitly empty upload', async () => {
  const { dir, send, receipt } = await shard(null);
  for (const flags of [[], ['--shard', '00'], ['--manifest', '--shard', '0']]) await expect(upload(dir, ...flags)).rejects.toThrow('--shard');
  await send();
  expect(await receipt()).toMatchObject({ objects: 0, bytes: 0 });
  expect(store.objects.size).toBe(0);
});

it('refuses extra, missing, mixed, duplicated or changed files', async () => {
  const { dir, send } = await shard();
  await mkdir(join(dir, '10'));
  await expect(send()).rejects.toThrow('Unexpected file');
  await rm(join(dir, '10'), { recursive: true });
  await rm(join(dir, path));
  await expect(send()).rejects.toThrow('Missing file');
  for (const changes of [
    { shard: 1 }, { build }, { stored: [record(tile), record(tile)] }, { stored: [[2048, 784, tile.length, sha256(tile)]] },
    { stored: [[576, 784, tile.length - 1, sha256(tile)]] }, { stored: [[576, 784, tile.length, 'a'.repeat(64)]] }
  ]) await expect((await shard(tile, changes)).send()).rejects.toThrow();
  expect(store.objects.size).toBe(0);
});

it('checks AVRG version, method, pin, zoom, address, planes, step, padding and one bounded stream independently of the digest', async () => {
  for (const offset of [0, 4, 12, 13, 17, 18, 20, 22, 23, 25, 63]) {
    const changed = Buffer.from(tile);
    changed[offset] ^= 1;
    await expect((await shard(changed)).send(), `byte ${offset}`).rejects.toThrow();
  }
  for (const stream of [deflateRawSync(Buffer.alloc(1)), deflateRawSync(Buffer.alloc(524289)), tile.subarray(64, -1), Buffer.concat([tile.subarray(64), Buffer.alloc(1)])]) {
    await expect((await shard(Buffer.concat([tile.subarray(0, 64), stream]))).send()).rejects.toThrow();
  }
  expect(store.objects.size).toBe(0);
});

it('withholds receipts on failure or a competing immutable upload', async () => {
  const { dir, send, receipt } = await shard();
  await writeFile(join(dir, 'receipt-0.json'), '{}');
  store.failKey = key;
  await expect(send()).rejects.toThrow('injected failure');
  await expect(receipt()).rejects.toMatchObject({ code: 'ENOENT' });
  store.failKey = '';
  const competing = Buffer.alloc(tile.length);
  store.beforePut = () => store.set(key, competing);
  await expect(send()).rejects.toThrow('Immutable');
  expect(store.bytes(key)).toBe(competing);
  await expect(receipt()).rejects.toMatchObject({ code: 'ENOENT' });
});

it('refuses to seal a mismatched target, release, digest, AVRM header or bitmap', async () => {
  const body = manifest();
  for (const changes of [{ build }, { bucket: 'production' }, { sha256: 'a'.repeat(64) }, { objects: 2 }, { omitted: 0 }]) {
    await expect(seal(body, changes)).rejects.toThrow();
  }
  for (const offset of [0, 4, 12, 13, 17, 18, 20, 24, 28]) {
    const changed = Buffer.from(body);
    changed[offset] ^= 1;
    await expect(seal(changed), `byte ${offset}`).rejects.toThrow();
  }
  await expect(seal(manifest(4))).rejects.toThrow('outside built mask');
  await expect(seal(manifest(0))).rejects.toThrow('counts');
  expect(store.objects.size).toBe(0);
});
