// Size of an offline pack: the map-data chunks `packTiles` lists for a box, fetched as the app's spans.
// Usage: node --import tsx scripts/pack-size.ts --bbox west,south,east,north [--models gfs,icon-eu] [--detail west,south,east,north]
//   [--frames 5] [--api https://windy-av-api-production.jdorrance.workers.dev]
// Fetches `--frames` frames spread over the run per model (0 = every frame) and scales to the whole run.
// Prints one row per model and kind: requests, wire bytes and stored bytes for the run.
import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';
import { frameChunkPath, frameLayoutPath, framePath, latestManifestPath, runPath } from '@av/contracts/paths';
import type { GeographicBounds } from '@av/contracts/geometry';
import { projectClientManifest } from '@av/contracts/manifest-client';
import { parseFrameLayout } from '@av/contracts/wind-data';
import { packSpans, packTiles } from '../packages/client/src/client-pack-plan.ts';

const run = promisify(execFile);
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length - 1; i++) {
  if ((argv[i] === '--bbox' || argv[i] === '--detail') && /^-(?:\d|\.)/.test(argv[i + 1]!)) argv.splice(i, 2, `${argv[i]}=${argv[i + 1]}`);
}
const { values: args } = parseArgs({ args: argv, strict: true, options: { bbox: { type: 'string' }, models: { type: 'string' }, detail: { type: 'string' }, frames: { type: 'string', default: '5' }, api: { type: 'string' } } });
const box = (value: string | undefined): GeographicBounds | undefined => {
  if (value === undefined) return undefined;
  const parts = value.split(',').map(Number);
  if (parts.length !== 4 || !parts.every(Number.isFinite)) throw new Error(`Invalid box ${value}`);
  return parts as unknown as GeographicBounds;
};
const api = (args.api ?? 'https://windy-av-api-production.jdorrance.workers.dev').replace(/\/+$/, '');
const bounds = box(args.bbox), detail = box(args.detail), sample = Number(args.frames);
if (!Number.isSafeInteger(sample) || sample < 0) throw new Error(`Invalid --frames ${args.frames}`);
if (!bounds) throw new Error('Pass --bbox west,south,east,north');

const body = async (url: string): Promise<Uint8Array> => new Uint8Array((await run('curl', ['-sf', '--compressed', url], { encoding: 'buffer', maxBuffer: 64 << 20 })).stdout);
/** Wire bytes of `url` with gzip accepted. */
const wire = async (url: string): Promise<number> => {
  const { stdout } = await run('curl', ['-s', '--compressed', '-o', '/dev/null', '-w', '%{size_download} %{http_code}', url]);
  const [bytes, status] = stdout.split(' ');
  if (status !== '200') throw new Error(`${status} ${url}`);
  return Number(bytes);
};
async function pool<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => { while (next < items.length) { const index = next++; results[index] = await work(items[index]!); } }));
  return results;
}

const catalog = JSON.parse(new TextDecoder().decode(await body(`${api}/v1/catalog`))) as { models: Array<{ model: string }> };
const models = args.models?.split(',') ?? catalog.models.map(model => model.model);
const rows: Array<Record<string, string | number>> = [];
for (const model of models) {
  const latest = JSON.parse(new TextDecoder().decode(await body(api + latestManifestPath(model)))) as { manifest: unknown };
  const { manifest } = projectClientManifest(latest.manifest);
  const native = manifest.surfaces.find(surface => surface.kind === 'native')?.grid, fine = manifest.surfaces.find(surface => surface.kind === 'fine')?.grid;
  if (!native || !fine || !manifest.mapData) { console.error(`${model}: no map data`); continue; }
  const root = api + runPath({ model, buildId: manifest.buildId });
  const layout = parseFrameLayout(await body(frameLayoutPath(root)));
  const tiles = packTiles(layout, { native, fine }, bounds, detail ? { detail: [detail] } : {}), spans = packSpans(tiles);
  const frames = manifest.frames.slice(0, manifest.mapFrameCount ?? manifest.frames.length);
  const picked = sample > 0 && sample < frames.length ? Array.from({ length: sample }, (_, index) => frames[Math.floor((index + 0.5) * frames.length / sample)]!) : frames;
  const started = Date.now();
  const fetched = await pool(picked.flatMap(frame => spans.map(span => ({ frame: frame.id, span }))), 8, async ({ frame, span }) =>
    ({ kind: span.kind, wire: await wire(frameChunkPath(framePath(root, frame), span.kind, span.first, span.last)) }));
  const scale = frames.length / picked.length, seconds = (Date.now() - started) / 1000;
  for (const kind of [...new Set(spans.map(span => span.kind))]) {
    const kindTiles = tiles.filter(tile => tile.kind === kind);
    rows.push({ model, kind, frames: frames.length, tilesPerFrame: kindTiles.length, requests: spans.filter(span => span.kind === kind).length * frames.length,
      wireMB: +(fetched.filter(item => item.kind === kind).reduce((sum, item) => sum + item.wire, 0) * scale / 1e6).toFixed(2),
      storedMB: +(kindTiles.reduce((sum, tile) => sum + tile.bytes, 0) * frames.length / 1e6).toFixed(2) });
  }
  const mine = rows.filter(row => row.model === model);
  rows.push({ model, kind: 'TOTAL', frames: frames.length, tilesPerFrame: tiles.length, requests: spans.length * frames.length,
    wireMB: +mine.reduce((sum, row) => sum + Number(row.wireMB), 0).toFixed(2), storedMB: +mine.reduce((sum, row) => sum + Number(row.storedMB), 0).toFixed(2), sampleSeconds: +seconds.toFixed(1) });
}
console.table(rows);
