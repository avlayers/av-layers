import { afterEach, expect, it, vi } from 'vitest';
import { WindDataCache } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import { fixtureBuild } from '~tests/forecast-fixture';
import { startDiscovery } from './discovery-handoff';
import { warmAuto } from './warm-auto';
import type { Services } from './services';

afterEach(() => { vi.unstubAllGlobals(); });

function setup() {
  const build = fixtureBuild();
  build.expiresAtMs = Date.now() + 60_000; build.manifest.expiresAt = new Date(build.expiresAtMs).toISOString();
  build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 512 };
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }));
  const services = {
    api: { latest: vi.fn(async () => build), run: vi.fn(async () => build), catalog: vi.fn(async () => []) },
    mapSource: { baseUrl: 'https://api.test', cache: new WindDataCache(), fetchImpl, retries: 0 }
  } as unknown as Services;
  const settled = async () => { await new Promise(resolve => setTimeout(resolve, 0)); return fetchImpl.mock.calls.map(([input]) => String(input)); };
  return { build, services, settled };
}

it("requests the descriptor of the hour a model link opens on, for latest and run links", async () => {
  for (const run of [null, 'r1']) {
    const { build, services, settled } = setup(), frame = renderedFrames(build.manifest)[1]!;
    startDiscovery(services, build.manifest.model, null, run, frame.validTime);
    expect(await settled()).toEqual([`https://api.test/v1/models/${build.manifest.model}/runs/${build.manifest.buildId}/data/${frame.id}`]);
  }
});

it('waits for the Auto probe and skips prefetch under Save-Data', async () => {
  const auto = setup();
  expect(startDiscovery(auto.services, 'auto').prepare).toBeTypeOf('function');
  expect(await auto.settled()).toEqual([]);
  vi.stubGlobal('navigator', { connection: { saveData: true } });
  const saving = setup();
  expect(startDiscovery(saving.services, 'auto').prepare).toBeUndefined();
  startDiscovery(saving.services, saving.build.manifest.model);
  expect(await saving.settled()).toEqual([]);
});

const colorado = new URLSearchParams('lat=39.75&lon=-105.25&z=7');
const models = ['hrdps', 'rrfs', 'gfs'].map((model, i) => ({ model, available: true, nominalDxMeters: (i + 1) * 2500 }));

it.each(['link', 'first', 'in-grid', 'device', 'started'])('starts one more candidate only after a grid miss (%s)', async kind => {
  const { services, settled } = setup();
  vi.mocked(services.api.catalog).mockResolvedValue(models);
  const first = fixtureBuild({ model: 'hrdps' });
  const second = fixtureBuild({ model: 'rrfs' });
  let started = false;
  vi.mocked(services.api.latest).mockImplementationOnce(async () => {
    started = kind === 'started';
    return kind === 'device' ? { ...first, fromDevice: true } : first;
  }).mockResolvedValueOnce(second);
  const handoff = startDiscovery(services, 'auto');
  const area = kind === 'first' ? Promise.resolve({ lat: 39.75, lon: -105.25, zone: 'America/Denver' }) : null;
  const params = area ? new URLSearchParams() : kind === 'in-grid' ? new URLSearchParams('lat=50&lon=-105&z=7') : colorado;
  await warmAuto(services, handoff, params, area, () => started);
  const expected = kind === 'first' || kind === 'link' ? ['hrdps', 'rrfs'] : ['hrdps'];
  expect(vi.mocked(services.api.latest).mock.calls.map(([model]) => model)).toEqual(expected);
  expect([...handoff.latest!.keys()]).toEqual(expected);
  expect(await settled()).toEqual([]);
});

it.each(['aborted', 'started', 'globe', 'saving', 'hint'])('skips cold metadata on %s', async kind => {
  const { services } = setup();
  vi.mocked(services.api.catalog).mockResolvedValue(models);
  if (kind === 'saving') vi.stubGlobal('navigator', { connection: { effectiveType: '2g' } });
  const handoff = startDiscovery(services, 'auto', kind === 'hint' ? 'rrfs' : null);
  if (kind === 'aborted') handoff.controller.abort();
  await warmAuto(services, handoff, kind === 'globe' ? new URLSearchParams('lat=39&lon=-105&z=2') : colorado, null, () => kind === 'started');
  expect(services.api.latest).toHaveBeenCalledTimes(kind === 'hint' ? 1 : 0);
});

it.each([1536, 32768])('leaves a half-world camera to viewport discovery at %i px', async width => {
  vi.stubGlobal('innerWidth', width);
  const { services } = setup();
  vi.mocked(services.api.catalog).mockResolvedValue(models);
  const handoff = startDiscovery(services, 'auto');
  const area = width === 32768 ? Promise.resolve({ lat: 39.75, lon: -105.25, zone: 'America/Denver' }) : null;
  const params = area ? new URLSearchParams() : new URLSearchParams('lat=39.75&lon=-105.25&z=2.5');
  await warmAuto(services, handoff, params, area, () => false);
  expect(services.api.latest).not.toHaveBeenCalled();
});
