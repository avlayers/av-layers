import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { runConcurrent } from '../concurrent.js';
import { writeImmutable } from '../immutable-upload.js';
import { r2Storage } from '../storage.js';
import { loadWranglerConfig } from '../../../../scripts/operations.js';

/** Same pattern the API checks before forming a key (apps/api/src/ridge.ts). */
const BUILD = /^ridge-v2-[0-9a-f]{8}-[0-9]{8}T[0-9]{4}Z$/;
const TILE = /^10\/(0|[1-9][0-9]{0,2}|10[01][0-9]|102[0-3])\/(0|[1-9][0-9]{0,2}|10[01][0-9]|102[0-3])\.ridge$/;
const CONCURRENCY = 32;

/**
 * Uploads a ridge build directory written by build.py to `terrain/ridge/<build>/`. Tiles overwrite, since a rerun shard
 * on other hardware can round a few codes differently, and are refused once the build has a manifest. `--manifest`
 * uploads `manifest.bin` write-once, after every shard has finished, so a manifest always names a complete build.
 *
 *     pnpm ridge upload --build ID --dir tiles/ [--manifest]
 */
export async function runRidge(args = process.argv.slice(2), environment: NodeJS.ProcessEnv = process.env): Promise<void> {
  const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true,
    options: { build: { type: 'string' }, dir: { type: 'string' }, manifest: { type: 'boolean' } } });
  if (positionals.join() !== 'upload' || !values.dir || !values.build) throw new Error('Usage: pnpm ridge upload --build ID --dir DIR [--manifest]');
  const { build, dir } = values;
  if (!BUILD.test(build)) throw new Error(`Invalid ridge build id: ${build}`);
  const files = values.manifest ? ['manifest.bin'] : await tiles(dir);
  const env = { ...environment };
  if (!env.R2_BUCKET && (env.TARGET_ENV === 'staging' || env.TARGET_ENV === 'production')) env.R2_BUCKET = loadWranglerConfig()[env.TARGET_ENV].bucket;
  const store = r2Storage(env), prefix = `terrain/ridge/${build}/`;
  if (!values.manifest && await store.head(`${prefix}manifest.bin`)) throw new Error(`${build} is published; its tiles are final`);
  let bytes = 0;
  await runConcurrent(files, CONCURRENCY, async name => {
    const body = await readFile(join(dir, name)), key = prefix + name;
    bytes += body.byteLength;
    if (values.manifest) {
      if (body.subarray(0, 4).toString() !== 'AVRM' || body.subarray(13, 17).toString('hex') !== build.slice(9, 17)) throw new Error(`${name} does not belong to ${build}`);
      await writeImmutable(store, key, body, { contentType: 'application/octet-stream' });
    } else await store.put(key, body, {}, 'application/octet-stream', createHash('md5').update(body).digest('base64'));
  });
  console.log(JSON.stringify({ event: 'ridge-upload', build, objects: files.length, bytes }));
}

async function tiles(dir: string): Promise<string[]> {
  const names = (await readdir(join(dir, '10'), { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'));
  const bad = names.find(name => !TILE.test(name));
  if (bad) throw new Error(`Unexpected file in ridge build: ${bad}`);
  if (!names.length) throw new Error(`No ridge tiles under ${dir}/10`);
  return names.sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runRidge().catch(error => { console.error(error); process.exitCode = 1; });
}
