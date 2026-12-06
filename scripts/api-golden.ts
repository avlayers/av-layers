/**
 * Byte-for-byte API parity between two checkouts on the synthetic offline fixture.
 *
 *   node --import tsx scripts/api-golden.ts --baseline ../avl-baseline
 *
 * Serves the same seeded fixture from both checkouts, requests every route in
 * docs/reference/openapi.json with concrete parameters taken from the fixture build,
 * and compares status, body SHA-256 and the caching headers clients rely on. A path prefixed `HEAD ` or `304 ` is
 * sent as HEAD, or with `If-None-Match: *`.
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { prepareFixtureData, startFixtureStack } from './fixture-stack.js';

const HEADERS = ['content-type', 'cache-control', 'etag', 'access-control-allow-origin', 'access-control-expose-headers', 'content-encoding', 'retry-after'] as const;

interface Observation { status: number; sha256: string; headers: Record<string, string | null> }

async function observe(apiUrl: string, request: string): Promise<Observation> {
  const [, mode, path] = /^(?:(HEAD|304) )?(.*)$/.exec(request)!;
  const response = await fetch(`${apiUrl}${path}`, { method: mode === 'HEAD' ? 'HEAD' : 'GET', headers: mode === '304' ? { 'if-none-match': '*' } : {} });
  const body = stable(new Uint8Array(await response.arrayBuffer()), response.headers.get('content-type'), apiUrl);
  return {
    status: response.status,
    sha256: createHash('sha256').update(body).digest('hex'),
    // Sample/profile ETags digest the request URL, origin included; the body hash covers content.
    headers: Object.fromEntries(HEADERS.map(name => [name, name === 'etag' ? response.headers.get(name)?.replace(/[0-9a-f]{64}/g, 'DIGEST') ?? null : response.headers.get(name)]))
  };
}

/** Concrete request paths for every documented route, derived from the fixture build. */
async function routePaths(apiUrl: string, model: string): Promise<string[]> {
  const latest = await (await fetch(`${apiUrl}/v1/models/${model}/latest`)).json() as { pointer: { latestBuildId: string } };
  const buildId = latest.pointer.latestBuildId;
  const run = `/v1/models/${model}/runs/${buildId}`;
  const manifest = await (await fetch(`${apiUrl}${run}`)).json() as { frames: { id: string }[]; layers: string[] };
  const frame = manifest.frames[0]!.id, lastFrame = manifest.frames.at(-1)!.id;
  const point = 'lat=40&lon=-100';
  const paths = [
    '/healthz', '/openapi.json', '/v1/catalog',
    `/v1/models/${model}/latest`, `/v1/models/${model}/latest?expand=manifest`, `/v1/models/${model}/runs`,
    run, `${run}/provenance`, `${run}/provenance?frame=${frame}`,
    `${run}/sample?${point}&frame=${frame}`, `${run}/sample?${point}`, `${run}/sample?${point}&frame=${lastFrame}`,
    `${run}/samples?points=40,-100;41,-99&frame=${frame}`, `${run}/samples?points=40,-100|41,-99&frame=${frame}`,
    `${run}/profile?${point}&frame=${frame}`, `${run}/profile?${point}`,
    `${run}/data/${frame}`,
    '/v1/palettes/lift.json', '/v1/palettes/lift.svg', '/v1/palettes/rain.json', '/v1/palettes/rain.svg',
    `/v1/models/not-a-model/latest`, `${run}/sample?lat=999&lon=0`, `/v1/models/${model}/runs/nope`,
    `${run}/data-layout`, `${run}/data/${frame}/wind/0`, `${run}/data/${frame}/fine/0`, `${run}/data/${frame}/overview-2/0-3`,
    `${run}/data/${frame}/lift-2/0`, `${run}/data/${frame}/field-precip-rate/0`, `${run}/data/${frame}/pack?spans=wind:0,overview-2:0-3,overview-2:5-6,field-precip-rate:0`,
    `${run}/series`, `${run}/series/pack?runs=fine:0:0`, `${run}/route-pack?block=0,0&day=0`, `${run}/route-packs?blocks=0,0&day=0`,
    // Invalid requests: status, code and detail.
    `${run}/sample?lat=40`, `${run}/sample?${point}&foo=1`, `${run}/sample?lat=40&lat=41&lon=-100`, `/v1/models/${model}/latest?expand=x`,
    '/healthz?x=1', `/v1/events/lift-fallback?model=${model}`, '/v1/palettes/nope.json', `${run}/data/${frame}/bogus/0`,
    `${run}/data/${frame}/pack?spans=x`, `${run}/series/pack?runs=x`, `${run}/route-pack?block=x&day=0`, `${run}/route-packs?blocks=0,0;0,0&day=0`,
    `/tiles/${model}/${buildId}/nope/${frame}/0/0/0.webp`, `/tiles/${model}/${buildId}/${manifest.layers[0]}/${frame}/0/0/x.webp`,
    `/tiles/${model}/${buildId}/${manifest.layers[0]}/${frame}/1/5/0.webp`,
    // HEAD and conditional requests.
    'HEAD /v1/catalog', `HEAD ${run}`, `304 ${run}`, `304 ${run}/data/${frame}/wind/0`, `304 ${run}/sample?${point}&frame=${frame}`,
    `304 /tiles/${model}/${buildId}/${manifest.layers[0]}/${frame}/0/0/0.webp`, '304 /v1/palettes/lift.json', '304 /openapi.json'
  ];
  for (const layer of manifest.layers) {
    paths.push(`${run}/layers/${layer}/${frame}/tilejson.json`);
    for (const [z, x, y] of [[0, 0, 0], [1, 0, 0], [2, 0, 1], [2, 1, 1]]) paths.push(`/tiles/${model}/${buildId}/${layer}/${frame}/${z}/${x}/${y}.webp`);
  }
  return paths;
}

/** Wall-clock fields that legitimately differ between two runs seconds apart. */
const CLOCK_FIELDS = new Set(['ageSeconds', 'cycleAgeSeconds', 'horizonRemainingSeconds']);
function stable(body: Uint8Array, type: string | null, origin: string): Uint8Array {
  if (!type?.includes('json')) return body;
  try {
    const text = new TextDecoder().decode(body).replaceAll(origin, 'ORIGIN');
    return new TextEncoder().encode(JSON.stringify(JSON.parse(text), (key, value) => CLOCK_FIELDS.has(key) ? 0 : value));
  } catch { return body; }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ strict: true, allowPositionals: false, options: { baseline: { type: 'string' } } });
  if (!values.baseline) throw new Error('--baseline <checkout> is required');
  const data = await prepareFixtureData();
  try {
    const collect = async (root?: string) => {
      const stack = await startFixtureStack(data, root);
      try {
        const paths = await routePaths(stack.apiUrl, data.model);
        const seen = new Map<string, Observation>();
        for (const path of paths) seen.set(path, await observe(stack.apiUrl, path));
        return seen;
      } finally { await stack.close(); }
    };
    const baseline = await collect(resolve(values.baseline));
    const candidate = await collect();
    let failures = 0;
    for (const [path, expected] of baseline) {
      const actual = candidate.get(path);
      // TTLs count down between the two runs.
      const control = actual?.headers['cache-control']?.replace(/(max-age=)(\d+)/g, (match, name: string, value: string) => {
        const before = /max-age=(\d+)/.exec(expected.headers['cache-control'] ?? '')?.[1];
        return before !== undefined && Math.abs(Number(before) - Number(value)) <= 5 ? name + before : match;
      });
      const same = actual && JSON.stringify({ ...actual, headers: { ...actual.headers, 'cache-control': control ?? null } }) === JSON.stringify(expected);
      if (!same) { failures++; console.log(`DIFF ${path}\n  baseline  ${JSON.stringify(expected)}\n  candidate ${JSON.stringify(actual)}`); }
    }
    const statuses = [...baseline.values()].map(o => o.status).join(',');
    console.log(`${baseline.size - failures}/${baseline.size} routes identical (baseline statuses ${statuses})`);
    process.exitCode = failures ? 1 : 0;
  } finally {
    await data.dispose();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`api-golden: ${error instanceof Error ? error.stack ?? error.message : String(error)}`); process.exitCode = 1; });
}
