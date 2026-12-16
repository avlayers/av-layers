import { probeKey, probeMessage, probeSchema, PROBE_LIFETIME_MS, PROBE_LIMIT } from '@av/contracts';
import { fail } from './problem';
import { getR2Object, parseBoundedJson, readObjectBytes, type WaitContext } from './resources';

export async function admitProbe(bucket: R2Bucket, request: Request, ctx: WaitContext, environment: string | undefined, model: string, build: string) {
  const match = /^AV-Probe ([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '');
  const reject = () => fail(404, 'not-retained', 'Build is expired or not retained');
  if (!match || !environment || request.method !== 'GET') return reject();
  const object = await getR2Object(bucket, probeKey(match[1]), ctx);
  if (!object) return reject();
  const bytes = await readObjectBytes(object, PROBE_LIMIT, false, ctx, request.signal);
  const probe = probeSchema.parse(parseBoundedJson(bytes));
  const ttl = probe.expires - Date.now();
  if (probe.environment !== environment || probe.model !== model || probe.entry.buildId !== build ||
    probe.entry.manifestKey !== `builds/${model}/${build}/manifest.json` || ttl <= 0 || ttl > PROBE_LIFETIME_MS) return reject();
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(probe.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const signature = Uint8Array.from(match[2].match(/../g)!, hex => parseInt(hex, 16));
  if (!await crypto.subtle.verify('HMAC', key, signature, probeMessage(probe, new URL(request.url)))) return reject();
  return probe;
}
