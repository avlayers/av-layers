// Replay only against a local fixture Worker. See docs/research/worker-memory.md.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

const port = Number(process.argv[2]), origin = 'http://127.0.0.1:' + port;
const stall = process.argv[3] === 'stall';
if (!Number.isInteger(port) || port < 1024 || port > 65135 || (process.argv[3] && !stall)) {
  throw Error('Usage: node scripts/worker-memory.mjs <local port> [stall]');
}
const inspector = '127.0.0.1:' + (port + 400);
const processes = execFileSync('ps', ['-eo', 'pid=,ppid=,command='], { encoding: 'utf8' })
  .trim().split('\n').filter(row => row.includes('/workerd serve ')).map(row => row.trim().split(/\s+/));
const parent = processes.find(row => row.includes('--socket-addr=entry=127.0.0.1:' + port))?.[1];
const pid = processes.find(row => row[1] === parent && row.includes('--inspector-addr=127.0.0.1:0'))?.[0];
if (!pid) throw Error('Missing inspected workerd process');
async function localJson(path) {
  const response = await fetch(origin + path, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
  if (!response.ok) throw Error(path + ' failed with ' + response.status);
  return response.json();
}
const { pointer } = await localJson('/v1/models/gfs/latest');
const root = origin + '/v1/models/gfs/runs/' + pointer.latestBuildId + '/';
const ws = new WebSocket('ws://' + inspector + '/ws', { headers: { origin: 'http://' + inspector } });
await once(ws, 'open', { signal: AbortSignal.timeout(10_000) });
let sample = 0, seen = 0, current, rss = 0;
let peak;
ws.onmessage = ({ data }) => {
  const { id, result } = JSON.parse(data);
  if (!id || id > sample || !result?.usedSize) return;
  seen++;
  current = { ...result, rss, combined: result.usedSize + result.backingStorageSize + result.embedderHeapUsedSize };
  if (peak) for (const [key, value] of Object.entries(current)) peak[key] = Math.max(peak[key] ?? 0, value);
};
function measure() {
  if (sample % 10 === 0) rss = Number(execFileSync('ps', ['-p', pid, '-o', 'rss='])) * 1024;
  ws.send(JSON.stringify({ id: ++sample, method: 'Runtime.getHeapUsage' }));
}
const timer = setInterval(measure, 100);
await wait(1000);
if (!current) throw Error('No CDP samples');
console.log({ pid, start: current });
peak = {};
const initialSamples = seen;
const statuses = {}, errors = {}, cache = {}, sizes = {}, active = new Set();
let cancelled = 0, drained = 0, r2Reads = 0, r2Bytes = 0, hits = 0, concurrency = 0;
async function read(path, cancel = false) {
  try {
    const response = await fetch(root + path, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
    const header = name => response.headers.get('x-av-' + name);
    r2Reads += Number(header('r2-reads'));
    r2Bytes += Number(header('r2-bytes'));
    hits += Number(header('cache-hits'));
    const result = header('response-cache');
    cache[result] = (cache[result] ?? 0) + 1;
    if (cancel && response.ok) {
      await wait(2500);
      await response.body.cancel();
      cancelled++;
    } else {
      const size = (await response.arrayBuffer()).byteLength;
      if (response.ok && size > 0) drained++;
      sizes[path] = Math.max(sizes[path] ?? 0, size);
    }
    statuses[response.status] = (statuses[response.status] ?? 0) + 1;
  } catch (error) {
    errors[error.name] = (errors[error.name] ?? 0) + 1;
  }
}
const start = performance.now();
if (stall) {
  const paths = Array.from({ length: 20 }, (_, i) => i < 8 ? 'series/pack?runs=fine:0:0'
    : i < 12 ? 'route-packs?blocks=0,0;1,0&day=0' : 'profile?lat=40&lon=' + (-130 + 10 * (i - 12)) + '&frame=all');
  await Promise.all(paths.map(path => read(path, true)));
  console.log({ cancelled, atRelease: current });
  await Promise.all([paths[0], paths[8], paths[12]].map(path => read(path)));
  concurrency = paths.length;
} else {
  const tiles = ['wind', 'fine', 'lift-2', 'overview-2'];
  for (let i = 0; i < 3000; i++) {
    await wait(Math.max(0, start + i * 100 - performance.now()));
    if (active.size >= 20) await Promise.race(active);
    const slot = i % 100, frame = i % 2 ? 'f002' : 'f001';
    const path = slot < 90 ? 'data/' + frame + '/' + tiles[(i >> 1) % 4] + '/0'
      : slot < 94 ? 'sample?lat=40&lon=-100&frame=' + frame : 'data/' + frame;
    const task = read(path).finally(() => active.delete(task));
    active.add(task);
    concurrency = Math.max(concurrency, active.size);
  }
  await Promise.all(active);
}
console.log({ seconds: (performance.now() - start) / 1000, statuses, errors, cancelled, drained, cache, sizes, r2Reads, r2Bytes, hits, concurrency, activePeak: peak });
const activeSamples = seen;
await wait(10_000);
clearInterval(timer);
ws.close();
console.log({ sample, seen, postDrain: current });
if (initialSamples === activeSamples || seen === activeSamples || statuses[200] !== (stall ? 23 : 3000) ||
    cancelled !== (stall ? 20 : 0) || drained !== (stall ? 3 : 3000)) throw Error('Incomplete replay');
if (stall) {
  const reservations = await localJson('/reservations');
  console.log(reservations);
  const { peakRead, peakResponse, reservedReadBytes, responseBytes } = reservations;
  if (!(peakRead > 0 && peakResponse > 0 && reservedReadBytes === 0 && responseBytes === 0)) throw Error('Check reservations');
}
// Wrangler's inspector proxy may keep its socket open after close().
setTimeout(() => process.exit(0), 1000).unref();
