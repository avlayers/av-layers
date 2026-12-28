import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SITE_TILES } from '@av/client/site-version';

/**
 * A frozen moment: `now`, the API's `catalog` and each model's `latest` as they were, and a cache of every read pinned to
 * a run. Pinned reads never change until the run's `expiresAt`, so a miss is filled live until then;
 * `catalog` and `latest` are only ever served frozen, so base and branch code read the same runs.
 */
interface FreezeMeta { readonly id: string; readonly now_utc: string; readonly api_origin: string; readonly app_origin: string; readonly site_version: string; readonly airspace_tag?: string }
export interface Freeze { readonly dir: string; readonly meta: FreezeMeta; readonly now: number }
/** `record` fetches anything live; `replay` fills only pinned reads live; `cache` never goes live. */
export type Mode = 'record' | 'replay' | 'cache';
/** Reads of one tool call, and the ones the freeze could not serve. */
export interface Reads { count: number; offCassette: string[] }

/** A read the freeze does not hold and can no longer get. Tools report it as unreadable data; the harness counts it. */
export class OffCassette extends Error {}

export function openFreeze(dir: string): Freeze {
  const meta = JSON.parse(readFileSync(join(dir, 'freeze.json'), 'utf8')) as FreezeMeta;
  if (meta.site_version !== SITE_TILES.version) throw new Error(`Freeze ${meta.id} has site release ${meta.site_version}, this checkout ${SITE_TILES.version}: make a new freeze`);
  return { dir, meta, now: Date.parse(meta.now_utc) };
}

export function createFreeze(dir: string, now: number, apiOrigin: string, appOrigin: string, airspaceTag?: string): Freeze {
  mkdirSync(join(dir, 'cache'), { recursive: true });
  const meta: FreezeMeta = { id: new Date(now).toISOString().slice(0, 16).replace(/[-:]/g, ''), now_utc: new Date(now).toISOString(), api_origin: apiOrigin, app_origin: appOrigin, site_version: SITE_TILES.version, airspace_tag: airspaceTag };
  writeFileSync(join(dir, 'freeze.json'), `${JSON.stringify(meta, null, 2)}\n`);
  return { dir, meta, now };
}

interface Entry { readonly key: string; readonly status: number; readonly headers: Record<string, string>; readonly body: string }
const pinned = (key: string) => key.includes('/runs/') && !/\/(?:xc\/|route-estimate\?)/.test(key);
const file = (freeze: Freeze, key: string) => join(freeze.dir, 'cache', `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.json`);
/** Product absence is a forecast answer. An expired run stays off the freeze. */
const keep = (status: number, code: unknown) => status === 200
  || (status === 404 && ['launches-not-ready', 'no-launches', 'xc-not-ready', 'no-xc', 'outside-domain'].includes(String(code)))
  || (status === 409 && code === 'product-unavailable') || (status === 503 && code === 'airspace-unavailable');

/** The forecast API as the freeze saw it. Counts every request into `reads`. */
export function freezeFetch(freeze: Freeze, mode: Mode, reads: Reads): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input)), key = url.pathname + url.search, path = file(freeze, key);
    reads.count++;
    if (existsSync(path)) return response(JSON.parse(readFileSync(path, 'utf8')) as Entry);
    if (mode === 'cache' || (mode === 'replay' && !pinned(key))) return miss(reads, key);
    const asset = key.startsWith('/airspace/');
    if (asset && (!freeze.meta.airspace_tag || !key.startsWith('/airspace/' + freeze.meta.airspace_tag + '/'))) return miss(reads, key);
    const live = await fetch(new URL(key, asset ? freeze.meta.app_origin : freeze.meta.api_origin), {
      headers: input instanceof Request ? input.headers : init?.headers, signal: input instanceof Request ? input.signal : init?.signal,
      redirect: 'manual'
    });
    // fetch has decoded the body already.
    const bytes = Buffer.from(await live.arrayBuffer()), headers = Object.fromEntries([...live.headers].filter(([name]) => name !== 'content-encoding' && name !== 'content-length'));
    // Errors are problem details: `title` holds the code.
    let code: unknown;
    if (!asset && [404, 409, 503].includes(live.status)) {
      try { code = (JSON.parse(bytes.toString()) as { title?: unknown }).title; } catch { /* An intermediary may send HTML. */ }
    }
    const entry = { key, status: live.status, headers, body: bytes.toString('base64') };
    if (keep(live.status, code) || (asset && live.status === 404)) {
      const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      writeFileSync(tmp, JSON.stringify(entry));
      renameSync(tmp, path);
    } else if (live.status === 404) return miss(reads, key);
    return response(entry);
  };
}

function miss(reads: Reads, key: string): never {
  reads.offCassette.push(key);
  throw new OffCassette(`Not in the freeze: ${key}`);
}
const response = ({ status, headers, body }: Entry) => new Response(status === 204 ? null : Buffer.from(body, 'base64'), { status, headers });

/** Site index and tiles from this checkout, as the deployed app serves them. Other hosts pass through. */
let served = false;
export function serveSiteFiles(appOrigin: string, publicDir: string): void {
  if (served) return;
  served = true;
  const real = globalThis.fetch, origin = new URL(appOrigin).origin;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== origin || !url.pathname.startsWith(`/sites/${SITE_TILES.version}/`)) return real(input, init);
    const path = join(publicDir, url.pathname);
    return existsSync(path) ? new Response(readFileSync(path), { headers: { 'content-type': 'application/json' } }) : new Response('not found', { status: 404 });
  };
}
