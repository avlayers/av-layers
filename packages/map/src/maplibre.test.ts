// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { xy, type Pos } from '@av/pilot';
import { land } from '@av/tokens';
import { createLand } from './maplibre.ts';

/** One name in every tile, and tiles that load at once, or come from memory without an event. */
const map = vi.hoisted(() => ({
  centre: [0, 0] as readonly [number, number],
  arrives: (_source: string): void => {},
  error: (_source?: string): void => {},
  idle: (): void => {},
  sources: new Map<
    string,
    { url?: string; tiles?: string[]; setUrl: ReturnType<typeof vi.fn>; setTiles: ReturnType<typeof vi.fn> }
  >()
}));
vi.mock('maplibre-gl', () => ({
  setWorkerUrl() {},
  Map: class {
    on(type: string, listener: (event: unknown) => void): void {
      if (type === 'data') map.arrives = sourceId => listener({ dataType: 'source', sourceId });
      else if (type === 'error') map.error = sourceId => listener({ sourceId });
      else if (type === 'idle') map.idle = () => listener({});
    }
    getSource = (id: string) => map.sources.get(id) ?? {};
    jumpTo({ center }: { readonly center: readonly [number, number] }): void {
      map.centre = center;
    }
    redraw() {}
    querySourceFeatures = (_: string, { sourceLayer }: { readonly sourceLayer: string }) => {
      const [lon, lat] = map.centre;
      const properties = { class: 'town', name: `${lat.toFixed(1)} ${lon.toFixed(1)}` };
      return sourceLayer === 'place' ? [{ geometry: { type: 'Point', coordinates: map.centre }, properties }] : [];
    };
  }
}));

afterEach(() => {
  map.sources.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('reads the names again in other tiles, also in those that it had before, and not in the same ones', () => {
  const ground = createLand({ look: land.stone, heights: '', workerUrl: '' });
  ground.resize(400, 400, 1);
  const namesAt = ([x, y]: Pos): readonly string[] => {
    ground.draw({ x, y, k: 1 }, { w: 400, h: 400, below: 0 });
    return ground.names().map(({ text }) => text);
  };
  const [HERE, THERE] = [xy(47.1, 11.3), xy(47.1, 13)];
  map.arrives('land');
  expect([namesAt(HERE), namesAt(THERE), namesAt(HERE)]).toEqual([['47.1 11.3'], ['47.1 13.0'], ['47.1 11.3']]);
  const known = ground.names();
  namesAt([HERE[0] + 1, HERE[1]]);
  map.arrives('heights');
  expect(ground.names()).toBe(known);
});

it('queues failed sources while offline without timers, skips empty online backoff, and retries on reconnect', () => {
  vi.useFakeTimers();
  let online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  const landSrc = { url: 'https://tiles.example/land', setUrl: vi.fn(), setTiles: vi.fn() };
  const heightSrc = { tiles: ['https://tiles.example/{z}/{x}/{y}'], setUrl: vi.fn(), setTiles: vi.fn() };
  map.sources.set('land', landSrc);
  map.sources.set('heights', heightSrc);

  const ground = createLand({ look: land.stone, heights: '', workerUrl: '' });
  ground.resize(400, 400, 1);

  /* spurious online events with no lost sources do not advance retry backoff */
  for (let i = 0; i < 6; i++) window.dispatchEvent(new Event('online'));
  map.error('land');
  vi.advanceTimersByTime(1999);
  expect(landSrc.setUrl).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(landSrc.setUrl).toHaveBeenCalledTimes(1);
  map.idle();

  /* errors while offline accumulate without scheduling timers */
  online = false;
  map.error('land');
  map.error('heights');
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(60_000);
  expect([landSrc.setUrl.mock.calls.length, heightSrc.setTiles.mock.calls.length]).toEqual([1, 0]);

  /* coming back online retries everything queued while offline */
  online = true;
  window.dispatchEvent(new Event('online'));
  expect([landSrc.setUrl.mock.calls.length, heightSrc.setTiles.mock.calls.length]).toEqual([2, 1]);
  map.idle();

  /* going offline before a scheduled timer fires preserves the queued source for reconnect */
  map.error('heights');
  expect(vi.getTimerCount()).toBe(1);
  online = false;
  vi.advanceTimersByTime(2000);
  expect(heightSrc.setTiles).toHaveBeenCalledTimes(1);
  online = true;
  window.dispatchEvent(new Event('online'));
  expect(heightSrc.setTiles).toHaveBeenCalledTimes(2);
});
