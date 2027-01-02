import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ForecastCapacityError, WindDataCache, type ApiClient } from '@av/client';
import { WindCapacityError } from '@av/client/wind';
import type { LayerId } from '@av/contracts/layers';
import { latLon, xy, type Box } from '@av/pilot';
import { mapSourceWith } from '../../../test/mapsource.ts';
import { buildOf, CYCLE, firstHours, HOUR, NOW, PLACE } from '../../../test/served.ts';
import { clockAt } from '../../clock.ts';
import { blank, LOADING, ready, unserved, valueOf, type Reading } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import type { Runs } from '../runs/index.ts';
import { runFrom, type LiveRun } from '../runs/run.ts';
import { viewOf } from '../view.ts';
import type { Hold } from './retained.ts';
import { createMapSource, type Optional } from './source.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const BOX: Box = [195_000, 129_000, 196_000, 130_000];
function openDoor(missedTiles?: () => number, options: { max?: number; keepNeighbour?: boolean } = {}) {
  const { maps, requests } = mapSourceWith({ missedTiles });
  const { frame } = valueOf(maps.viewAt(BOX, 0, { model: null }))!;
  type Load = (hold: Hold, optional: Optional) => Promise<string>;
  const read = (what: string, load: Load, box = BOX): Reading<string> =>
    maps.read({
      kind: 'wind',
      frame,
      what,
      view: viewOf(box),
      load: (_signal, hold, optional) => load(hold, optional),
      max: 10,
      ...options,
      repeat: () => read(what, load, box)
    });
  return { read, requests, beginDraw: () => requests.beginDraw() };
}

async function hiddenNoon() {
  const { read, requests } = openDoor();
  const free = vi.fn();
  read('noon', async hold => {
    hold(free);
    return 'noon';
  });
  await vi.advanceTimersByTimeAsync(200);
  return { read, requests, free };
}

it.each([false, true])('reclaims hidden memory only on screen, including a parked map (ahead %s)', async ahead => {
  const { read, requests, free } = await hiddenNoon();
  const load = vi.fn(async (hold: Hold) => {
    if (!hold.isVisible) await new Promise<void>(resolve => hold.onPromote!(resolve));
    if (!free.mock.calls.length) throw new WindCapacityError();
    return 'one';
  });
  if (ahead) {
    requests.ahead(() => read('one', load), 1);
    await vi.advanceTimersByTimeAsync(200);
    expect(free).not.toHaveBeenCalled();
  }
  requests.beginDraw();
  expect(read('one', load)).toEqual(LOADING);
  requests.endDraw();
  await vi.advanceTimersByTimeAsync(200);
  expect(read('one', load)).toEqual(ready('one'));
  expect(load.mock.calls.map(([hold]) => hold.isVisible)).toEqual([!ahead, true]);
  expect(free).toHaveBeenCalledOnce();
});
it('does not clear hidden answers for a load handed from the screen to look-ahead', async () => {
  const { read, requests, free } = await hiddenNoon();
  const load = vi.fn(async () => {
    await new Promise(done => setTimeout(done, 50));
    throw new WindCapacityError();
  });
  requests.beginDraw();
  read('one', load);
  requests.endDraw();
  await vi.advanceTimersByTimeAsync(20);
  requests.beginDraw();
  requests.ahead(() => read('one', load), 1);
  requests.endDraw();
  await vi.advanceTimersByTimeAsync(200);
  expect(load).toHaveBeenCalledOnce();
  expect(free).not.toHaveBeenCalled();
});

it('makes room once for all answers that load at the same time', async () => {
  const { read, beginDraw } = openDoor();
  let room = 1;
  const load =
    (name: string) =>
    async (hold: Hold): Promise<string> => {
      const hasRoom = room >= 1;
      await new Promise(done => setTimeout(done, 10));
      if (!hasRoom) throw new WindCapacityError();
      room--;
      hold(() => {
        room += 3;
      });
      return name;
    };
  read('noon', load('noon'));
  await vi.advanceTimersByTimeAsync(3000);
  beginDraw();
  const readAll = () => ['one', 'two', 'three'].map(name => read(name, load(name)));
  readAll();
  await vi.advanceTimersByTimeAsync(300);
  expect(readAll()).toEqual(['one', 'two', 'three'].map(name => ready(name)));
});
it('shows an answer without a part that failed, and requests it again', async () => {
  const { read } = openDoor();
  let isDown = true;
  const part = async (): Promise<string> => {
    if (isDown) throw new Error('503');
    return 'gusts';
  };
  const load = async (_hold: Hold, optional: Optional) => `winds ${(await optional(part())) ?? '?'}`;
  read('one', load);
  await vi.advanceTimersByTimeAsync(200);
  expect(read('one', load)).toEqual(ready('winds ?', blank('failed')));
  isDown = false;
  await vi.advanceTimersByTimeAsync(3000);
  read('one', load);
  await vi.advanceTimersByTimeAsync(200);
  expect(read('one', load)).toEqual(ready('winds gusts'));
});
it('waits for a part for which the client had no room', async () => {
  const { read } = openDoor();
  let isFull = true;
  const part = async (): Promise<string> => {
    if (isFull) throw new ForecastCapacityError('queue-full', 'Forecast request queue is full');
    return 'gusts';
  };
  const load = async (_hold: Hold, optional: Optional) => `winds ${(await optional(part())) ?? '?'}`;
  read('one', load);
  await vi.advanceTimersByTimeAsync(1000);
  expect(read('one', load)).toBe(LOADING);
  isFull = false;
  await vi.advanceTimersByTimeAsync(300);
  expect(read('one', load)).toEqual(ready('winds gusts'));
});
it('does not clear the memory for another error of its limits', async () => {
  const { read } = openDoor();
  const free = vi.fn();
  read('noon', async hold => {
    hold(free);
    return 'noon';
  });
  await vi.advanceTimersByTimeAsync(3000);
  const wrong = async (): Promise<string> => {
    throw new ForecastCapacityError('configuration', 'Limits do not fit');
  };
  read('one', wrong);
  await vi.advanceTimersByTimeAsync(200);
  expect([free.mock.calls.length, read('one', wrong)]).toEqual([0, blank('failed')]);
});
it('does not clear hidden map answers when the request queue is full', async () => {
  const { read } = openDoor();
  const free = vi.fn();
  read('noon', async hold => {
    hold(free);
    return 'noon';
  });
  await vi.advanceTimersByTimeAsync(3000);
  let full = true;
  const queued = async (): Promise<string> => {
    if (full) throw new ForecastCapacityError('queue-full', 'Forecast request queue is full');
    return 'one';
  };
  read('one', queued);
  await vi.advanceTimersByTimeAsync(1000);
  expect([free.mock.calls.length, read('one', queued)]).toEqual([0, LOADING]);
  full = false;
  await vi.advanceTimersByTimeAsync(300);
  expect([free.mock.calls.length, read('one', queued)]).toEqual([0, ready('one')]);
});
it('forgets failed tiles of both frames of the hour before it loads', async () => {
  const forget = vi.spyOn(WindDataCache.prototype, 'clearFailuresFor');
  const { maps } = mapSourceWith({});
  const { frame } = valueOf(maps.viewAt(BOX, 0, { model: null }))!;
  const moment = { now: { ...frame.moment.now, id: 'f1' }, next: { ...frame.moment.next, id: 'f2' } };
  const load = async (): Promise<string> => 'winds';
  maps.read({ kind: 'wind', frame: { ...frame, moment }, view: viewOf(BOX), load, max: 1, repeat() {} });
  await vi.advanceTimersByTimeAsync(200);
  expect(forget.mock.calls.map(([, id]) => id)).toEqual(['f1', 'f2']);
  forget.mockRestore();
});
describe('the run of a place', () => {
  const sourceWith = (chain: Runs['chain'], over: Reading<readonly LiveRun[]> = ready([])) =>
    createMapSource({
      api: {} as ApiClient,
      requests: new RequestCache(),
      runs: { chain, over: () => over } as unknown as Runs,
      clockOf: () => clockAt('Europe/Vienna', NOW),
      source: { baseUrl: 'https://api.test', cache: new WindDataCache() },
      missedTiles: () => 0
    });
  const sourceOf = (...runs: readonly LiveRun[]) => sourceWith(() => ready(runs));
  const run = (shown: number, isStored = false): LiveRun => {
    const build = buildOf({ model: 'gfs', id: 'b', cycle: CYCLE, hours: firstHours(48), shown });
    return { ...runFrom(build, () => NOW), isStored };
  };
  const frameAt = (one: LiveRun, hour: number) => sourceOf(one).frameAt(PLACE, CYCLE + hour * HOUR, { model: null });
  it('has maps only up to the last hour whose two frames have tiles', () => {
    expect(valueOf(frameAt(run(12), 11.7))?.moment.next.id).toBe('f12');
    /* the nearer frame has tiles, the one that ends the hour has none */
    expect(frameAt(run(12), 12.2)).toEqual(unserved('map-days'));
  });
  it('is the one at the middle of a view, or at another place in it if there is none, such as over the sea', () => {
    const [x, y] = xy(PLACE.lat, PLACE.lon);
    const isShown = (coast: number, box: Box): string => {
      const maps = sourceWith(({ lon }) => (lon < coast ? ready([run(48)]) : blank('outside')));
      const seen = maps.viewAt(box, CYCLE + 9 * HOUR, { model: null });
      return seen.state === 'ready' ? seen.value.frame.run.model : JSON.stringify(seen);
    };
    const box: Box = [x - 450, y - 450, x + 450, y + 450];
    /* land in the whole view, in its western third, and none */
    const coasts = [PLACE.lon + 5, latLon([x - 250, y]).lon, PLACE.lon - 5];
    expect(coasts.map(coast => isShown(coast, box))).toEqual(['gfs', 'gfs', JSON.stringify(blank('outside'))]);
  });
  describe('for a layer', () => {
    const named = (model: string): LiveRun =>
      runFrom(buildOf({ model, id: model, cycle: CYCLE, hours: firstHours(48) }), () => NOW);
    const isFrom = (
      layer: LayerId,
      models: readonly string[],
      lack: Reading<never> | null = null,
      model: string | null = null
    ) => {
      const all = models.map(named);
      /* the others do not reach later days than the finest one */
      const maps = sourceWith(() => ready(all.slice(0, 1)), ready(all, lack));
      const seen = maps.viewAt(BOX, CYCLE + 9 * HOUR, { model }, layer);
      return seen.state === 'ready' ? seen.value.frame.run.model : seen;
    };
    it('is the finest one that has it, with cells up to twice as large', () => {
      const canada = ['hrdps', 'rrfs', 'gfs'];
      expect(isFrom('cloud-cover-total', canada)).toBe('hrdps');
      expect(isFrom('cloud-cover-low', canada)).toBe('rrfs');
      expect(isFrom('cloud-cover-low', ['hrdps', 'gfs'])).toEqual(unserved('layer'));
      expect(isFrom('cloud-cover-low', canada, null, 'hrdps')).toEqual(unserved('layer'));
    });
    it('is any one for the visibility, which few models have', () => {
      expect(isFrom('visibility', ['icon-eu', 'gfs'])).toBe('gfs');
      expect(isFrom('visibility', ['icon-eu'])).toEqual(unserved('layer'));
    });
    it('is awaited while another one is loading, and fails with it', () => {
      const lacks = [LOADING, blank('failed')];
      expect(lacks.map(lack => isFrom('visibility', ['icon-eu'], lack))).toEqual(lacks);
      expect(lacks.map(lack => isFrom('wind-10m-u', ['icon-eu'], lack))).toEqual(['icon-eu', 'icon-eu']);
    });
  });
  it('has another name on the phone, which can lack some of its tiles', () => {
    const [served, stored] = [run(48), run(48, true)].map(one => valueOf(frameAt(one, 9))!.name);
    expect(served).not.toBe(stored);
  });
});
it('fails if only visible answers fill the memory', async () => {
  const { read } = openDoor();
  const full = async (): Promise<string> => {
    throw new WindCapacityError();
  };
  const load = async (_hold: Hold, optional: Optional): Promise<string> => (await optional(full())) ?? 'nothing';
  read('noon', load);
  await vi.advanceTimersByTimeAsync(200);
  expect(read('noon', load)).toEqual(blank('failed'));
});
it('returns the answer of a neighbouring view while the exact one is loading', async () => {
  const { read } = openDoor();
  const at = (x: number): Box => [x, 129_000, x + 500, 129_500];
  const mapView = (view: Box, load: () => Promise<string>): Reading<string> => read('noon', load, view);
  mapView(at(195_000), async () => 'west');
  await vi.advanceTimersByTimeAsync(200);
  const broken = async (): Promise<string> => {
    throw new Error('503');
  };
  expect(mapView(at(197_000), broken)).toEqual(ready('west', LOADING));
  await vi.advanceTimersByTimeAsync(200);
  expect(mapView(at(197_000), broken)).toEqual(ready('west', blank('failed')));
});
describe('panning with room for one wind answer', () => {
  const east: Box = [195_500, 129_000, 196_500, 130_000];
  async function pan(keepNeighbour = true) {
    const { read, requests } = openDoor(undefined, { max: 1, keepNeighbour });
    const release = vi.fn();
    const west = () =>
      read('noon', async hold => {
        hold(release);
        return 'west';
      });
    west();
    await vi.advanceTimersByTimeAsync(200);
    const next = () =>
      read(
        'noon',
        async () => {
          await new Promise(done => setTimeout(done, 100));
          return 'east';
        },
        east
      );
    requests.beginDraw();
    return { release, requests, next, west };
  }
  it('keeps the overlap across draws until the exact view takes over', async () => {
    const { release, requests, next } = await pan();
    expect(next()).toEqual(ready('west', LOADING));
    requests.endDraw();
    await vi.advanceTimersByTimeAsync(16);
    requests.beginDraw();
    expect(next()).toEqual(ready('west', LOADING));
    requests.endDraw();
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    requests.beginDraw();
    expect(next()).toEqual(ready('east'));
    requests.endDraw();
    expect(release).toHaveBeenCalledOnce();
  });
  it('reuses a displayed wind view on return and trims it 30 seconds after its last visible read', async () => {
    const { release, requests, next, west } = await pan();
    expect(west()).toEqual(ready('west'));
    requests.endDraw();
    const draw = (read: () => Reading<string>) => {
      requests.beginDraw();
      const answer = read();
      requests.endDraw();
      return answer;
    };
    await vi.advanceTimersByTimeAsync(200);
    expect(draw(next)).toEqual(ready('west', LOADING));
    await vi.advanceTimersByTimeAsync(200);
    expect(draw(next)).toEqual(ready('east'));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(draw(west)).toEqual(ready('west'));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(draw(next)).toEqual(ready('east'));
    expect(requests.peek(west)).toEqual(ready('west'));
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    draw(next);
    expect(release).toHaveBeenCalledOnce();
  });
  it('gives up even a recently displayed wind view under pressure', async () => {
    const { release, requests, next, west } = await pan();
    west();
    requests.endDraw();
    await vi.advanceTimersByTimeAsync(200);
    requests.beginDraw();
    next();
    requests.endDraw();
    expect(release).not.toHaveBeenCalled();
    requests.clearHidden(['wind']);
    expect(release).toHaveBeenCalledOnce();
    expect(requests.aheadLost).toEqual({ any: 0, room: 0 });
    expect(next()).toBe(LOADING);
    requests.dispose();
    expect(release).toHaveBeenCalledOnce();
  });
  it('trims other map answers as soon as they leave the view', async () => {
    const { release, requests, next } = await pan(false);
    expect(next()).toEqual(ready('west', LOADING));
    requests.endDraw();
    expect(release).toHaveBeenCalledOnce();
  });
  it('lets go of an overlap used only by look-ahead and peeks', async () => {
    const { release, requests, next } = await pan();
    requests.peek(next);
    requests.ahead(next, 1);
    requests.endDraw();
    expect(release).toHaveBeenCalledOnce();
  });
});
it('loads views one after another without skipping any', async () => {
  const { read } = openDoor();
  const at = (x: number): Box => [x, 129_000, x + 500, 129_500];
  const load = vi.fn(async (): Promise<string> => 'winds');
  read('noon', load, at(195_000));
  await vi.advanceTimersByTimeAsync(80);
  read('noon', load, at(205_000));
  await vi.advanceTimersByTimeAsync(200);
  expect(load).toHaveBeenCalledTimes(2);
});
it('shows an answer without tiles that the phone does not have, and requests it again', async () => {
  let missed = 0;
  let hasSignal = false;
  const { read } = openDoor(() => missed);
  const free = vi.fn();
  const load = vi.fn(async (hold: Hold) => {
    hold(free);
    if (hasSignal) return 'fine';
    missed++;
    return 'coarse';
  });
  read('one', load);
  await vi.advanceTimersByTimeAsync(200);
  expect(read('one', load)).toEqual(ready('coarse', blank('failed')));
  hasSignal = true;
  await vi.advanceTimersByTimeAsync(3000);
  read('one', load);
  await vi.advanceTimersByTimeAsync(200);
  expect([read('one', load), load.mock.calls.length, free.mock.calls.length]).toEqual([ready('fine'), 2, 1]);
});
