import type { Map as MapLibreMap } from 'maplibre-gl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelView } from '../../channels/channel';

interface FakeLayer {
  readonly setTheme: ReturnType<typeof vi.fn>;
  readonly show: ReturnType<typeof vi.fn>;
  readonly retry: ReturnType<typeof vi.fn>;
  readonly destroy: ReturnType<typeof vi.fn>;
  readonly watchFailed: ReturnType<typeof vi.fn>;
}

const loader = { fail: true, loads: 0, instances: [] as FakeLayer[] };

function fakeMap(zoom = 9) {
  const handlers: Record<string, Set<() => void>> = {};
  const bounds = { getWest: () => 6, getSouth: () => 45.5, getEast: () => 6.5, getNorth: () => 46 };
  return {
    on: vi.fn((event: string, handler: () => void) => { (handlers[event] ??= new Set()).add(handler); }),
    off: vi.fn((event: string, handler: () => void) => { handlers[event]?.delete(handler); }),
    emit: (event: string) => { for (const handler of [...(handlers[event] ?? [])]) handler(); },
    getBounds: () => bounds,
    getZoom: () => zoom
  };
}

const view = (overrides: Partial<ChannelView> = {}) => ({ theme: 'stone', peeking: false, airspaceVisible: true, ...overrides }) as ChannelView;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

async function createChannel() {
  vi.resetModules();
  vi.doMock('./airspace-layer', () => {
    loader.loads++;
    if (loader.fail) throw new Error('Failed to fetch dynamically imported module');
    class FakeAirspaceLayer implements FakeLayer {
      readonly setTheme = vi.fn();
      readonly show = vi.fn();
      readonly retry = vi.fn();
      readonly destroy = vi.fn();
      readonly watchFailed = vi.fn(() => () => undefined);
      constructor() { loader.instances.push(this); }
    }
    return { AirspaceLayer: FakeAirspaceLayer, airspaceFailedIn: () => false };
  });
  const { AirspaceChannel } = await import('./airspace-channel');
  const map = fakeMap();
  const heard: boolean[] = [];
  const channel = new AirspaceChannel(map as unknown as MapLibreMap, failed => heard.push(failed));
  return { map, heard, channel };
}

describe('AirspaceChannel module load failure', () => {
  beforeEach(() => {
    loader.fail = true;
    loader.loads = 0;
    loader.instances.length = 0;
  });

  it('reports failure on a rejected import, keeps it across moveend and unrelated updates, and recovers on retry', async () => {
    const { map, heard, channel } = await createChannel();

    channel.update(view());
    await flush();
    expect(heard).toEqual([true]);
    expect(loader.loads).toBe(1);
    expect(loader.instances).toHaveLength(0);

    // Map moves while the layer code is still missing: failure stays reported.
    map.emit('moveend');
    expect(heard).toEqual([true]);

    // Unrelated display updates do not re-fetch while codeFailed is set.
    channel.update(view({ theme: 'slate' }));
    await flush();
    expect(loader.loads).toBe(1);
    expect(heard).toEqual([true]);

    // Peeking hides the failure notice and un-peeking restores it without re-fetching.
    channel.update(view({ peeking: true }));
    expect(heard).toEqual([true, false]);
    channel.update(view({ peeking: false }));
    await flush();
    expect(heard).toEqual([true, false, true]);
    expect(loader.loads).toBe(1);

    // A retry that fails again re-attempts the import and keeps the failure without flickering false.
    channel.retry();
    await flush();
    expect(loader.loads).toBe(2);
    expect(heard).toEqual([true, false, true]);
    expect(loader.instances).toHaveLength(0);

    // A retry that succeeds creates the layer and clears the failure.
    loader.fail = false;
    channel.retry();
    await flush();
    expect(loader.loads).toBe(3);
    expect(loader.instances).toHaveLength(1);
    expect(loader.instances[0]!.show).toHaveBeenCalledWith(true);
    expect(heard).toEqual([true, false, true, false]);
  });

  it('clears failure on switch off and recovers cleanly when switched back on', async () => {
    const { heard, channel } = await createChannel();

    channel.update(view());
    await flush();
    expect(heard).toEqual([true]);

    // Switching off clears both the notice and the failed flag.
    channel.update(view({ airspaceVisible: false }));
    expect(heard).toEqual([true, false]);

    // Once connectivity returns, toggling back on loads the layer without flashing true.
    loader.fail = false;
    channel.update(view({ airspaceVisible: true }));
    await flush();
    expect(loader.instances).toHaveLength(1);
    expect(heard).toEqual([true, false]);
  });

  it('does not record code failure if switched off while the import is in flight', async () => {
    const { heard, channel } = await createChannel();

    channel.update(view({ airspaceVisible: true }));
    channel.update(view({ airspaceVisible: false }));
    await flush();
    expect(heard).toEqual([]);

    loader.fail = false;
    channel.update(view({ airspaceVisible: true }));
    await flush();
    expect(loader.instances).toHaveLength(1);
    expect(heard).toEqual([]);
  });

  it('ignores a rejected import and subsequent updates after destroy', async () => {
    const { heard, channel } = await createChannel();

    channel.update(view());
    channel.destroy();
    await flush();
    channel.update(view());
    channel.retry();
    await flush();
    expect(heard).toEqual([]);
    expect(loader.loads).toBe(1);
  });
});
