import type { Map as MapLibreMap } from 'maplibre-gl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelView } from '../../channels/channel';
import { AirspaceChannel } from './airspace-channel';

const loader = vi.hoisted(() => ({
  fail: true,
  instances: [] as { setTheme: ReturnType<typeof vi.fn>; show: ReturnType<typeof vi.fn>; retry: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>; watchFailed: ReturnType<typeof vi.fn> }[]
}));

vi.mock('./airspace-layer', () => {
  if (loader.fail) throw new Error('Failed to fetch dynamically imported module');
  class FakeAirspaceLayer {
    readonly setTheme = vi.fn();
    readonly show = vi.fn();
    readonly retry = vi.fn();
    readonly destroy = vi.fn();
    readonly watchFailed = vi.fn(() => () => undefined);
    constructor() { loader.instances.push(this); }
  }
  return { AirspaceLayer: FakeAirspaceLayer, airspaceFailedIn: () => false };
});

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

describe('AirspaceChannel module load failure', () => {
  beforeEach(() => {
    loader.fail = true;
    loader.instances.length = 0;
  });

  it('reports failure on a rejected import, keeps it across moveend, clears on switch off, and recovers on retry', async () => {
    const map = fakeMap();
    const heard: boolean[] = [];
    const channel = new AirspaceChannel(map as unknown as MapLibreMap, failed => heard.push(failed));

    channel.update(view());
    await flush();
    expect(heard).toEqual([true]);
    expect(loader.instances).toHaveLength(0);

    // Map moves while the layer code is still missing: failure stays reported.
    map.emit('moveend');
    expect(heard).toEqual([true]);

    // Switching off clears the failure notice.
    channel.update(view({ airspaceVisible: false }));
    expect(heard).toEqual([true, false]);

    // Switching back on while the import still fails reports failure again.
    channel.update(view({ airspaceVisible: true }));
    await flush();
    expect(heard).toEqual([true, false, true]);

    // A retry that fails again keeps the failure without flickering false.
    channel.retry();
    await flush();
    expect(heard).toEqual([true, false, true]);
    expect(loader.instances).toHaveLength(0);

    // A retry that succeeds creates the layer and clears the failure.
    loader.fail = false;
    channel.retry();
    await flush();
    expect(loader.instances).toHaveLength(1);
    expect(loader.instances[0]!.show).toHaveBeenCalledWith(true);
    expect(heard).toEqual([true, false, true, false]);
  });

  it('ignores a rejected import after destroy', async () => {
    const map = fakeMap();
    const heard: boolean[] = [];
    const channel = new AirspaceChannel(map as unknown as MapLibreMap, failed => heard.push(failed));

    channel.update(view());
    channel.destroy();
    await flush();
    expect(heard).toEqual([]);
  });
});
