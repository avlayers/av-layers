import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { probeKey, probeMessage, PROBE_PREFIX, type PublicationProbe } from '@av/contracts';
import { apiRequest, encodeJson, sha256Hex, waitContext, workerEnv } from './api-env';
import { createV5Fixture, NOW } from './v5-fixture';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

function candidate() {
  const { app, bucket, objects, manifest, buildId, request } = createV5Fixture();
  objects.delete('catalog/gfs/latest.json');
  const manifestKey = `builds/gfs/${buildId}/manifest.json`, nonce = 'a'.repeat(32);
  const probe: PublicationProbe = {
    environment: 'staging', model: 'gfs', secret: 'b'.repeat(64), digest: sha256Hex(objects.get(manifestKey)!),
    expires: Date.now() + 20_000, entry: { buildId, manifestKey, cycle: manifest.cycle, expiresAt: manifest.expiresAt }
  };
  objects.set(probeKey(nonce), encodeJson(probe));
  const path = `/v1/models/gfs/runs/${buildId}`;
  const mac = createHmac('sha256', probe.secret).update(probeMessage(probe, new URL('https://api.test' + path))).digest('hex');
  const read = (resource = path, environment = 'staging', signature = mac) => app.fetch(
    apiRequest(PROBE_PREFIX + resource, { headers: { authorization: `AV-Probe ${nonce}.${signature}` } }),
    { ...workerEnv(bucket), AV_PROBE_ENV: environment }, waitContext().ctx
  );
  return { read, request, path, probe, objects, nonce };
}

it('probes an unpublished manifest privately with a fresh digest check and no discovery', async () => {
  const { read, request, path, objects, probe, nonce } = candidate();
  expect((await request(path)).status).toBe(503);
  expect((await request(PROBE_PREFIX + path)).status).toBe(404);
  const response = await read();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('cloudflare-cdn-cache-control')).toBe('no-store');
  expect(await response.json()).toMatchObject({ buildId: probe.entry.buildId });
  expect((await request(path)).status).toBe(503);
  objects.set(probe.entry.manifestKey, encodeJson({}));
  expect((await read()).status).toBe(503);
  objects.delete(probeKey(nonce));
  expect((await read()).status).toBe(404);
});

it('binds candidate access to the signed resource, environment, digest and lifetime', async () => {
  const { read, path, nonce, objects, probe } = candidate();
  expect((await read(path, 'production')).status).toBe(404);
  expect((await read(path + '/provenance')).status).toBe(404);
  expect((await read(path + '2')).status).toBe(404);
  expect((await read(path, 'staging', 'a'.repeat(64))).status).toBe(404);
  objects.set(probeKey(nonce), encodeJson({ ...probe, digest: '0'.repeat(64) }));
  expect((await read()).status).toBe(404);
  objects.set(probeKey(nonce), encodeJson(probe));
  vi.setSystemTime(probe.expires);
  expect((await read()).status).toBe(404);
});
