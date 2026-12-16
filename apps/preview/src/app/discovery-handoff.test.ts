import { afterEach, expect, it, vi } from 'vitest';
import { WindDataCache } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import { fixtureBuild } from '~tests/forecast-fixture';
import { handFirstVisitBuild, startDiscovery } from './discovery-handoff';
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

it('requests no descriptor for Auto or under Save-Data', async () => {
  const auto = setup();
  startDiscovery(auto.services, 'auto');
  expect(await auto.settled()).toEqual([]);
  vi.stubGlobal('navigator', { connection: { saveData: true } });
  const saving = setup();
  startDiscovery(saving.services, saving.build.manifest.model);
  expect(await saving.settled()).toEqual([]);
});

it("hands on a first visit's likely Auto build beside the catalog, once and for Auto alone", async () => {
  const { build, services } = setup(), handoff = startDiscovery(services, 'auto');
  handFirstVisitBuild(services, handoff, 30, -40);
  expect(handoff.latest?.model).toBe('gfs');
  expect(await handoff.latest?.result).toBe(build);
  handFirstVisitBuild(services, handoff, 46.69, 7.86);
  expect(services.api.latest).toHaveBeenCalledTimes(1);
  const hinted = startDiscovery(services, 'auto', 'icon-eu');
  handFirstVisitBuild(services, hinted, 30, -40);
  expect(hinted.latest?.model).toBe('icon-eu');
  const explicit = startDiscovery(services, build.manifest.model);
  handFirstVisitBuild(services, explicit, 30, -40);
  expect(explicit.latest).toBeUndefined();
  expect(services.api.latest).toHaveBeenCalledTimes(3);
});
