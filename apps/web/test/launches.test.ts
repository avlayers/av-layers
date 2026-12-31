/** Launch assessment caching across drag frames within a stepped box. */
import { describe, expect, it, vi } from 'vitest';
import { LOADING, ready, valueOf } from '@av/feed';
import { isInBox, latLon, type Box, type Spot } from '@av/pilot';
import { Cache } from '@av/air/cache';
import * as state from '@av/state';
import { invalidate, S, viewBox } from '@av/state';
import { launchesInView } from '../src/map/launches.ts';
import { changed, feed, NOON, open, settle, use } from './app.ts';

describe('launch assessment caching', () => {
  it('assesses launches once per hour and stepped box during a 20-frame drag and skips when hidden', async () => {
    await open();
    S.map.k = 0.5;
    await settle();
    const [bx0, by0, bx1, by1] = viewBox();
    const step = 2 ** Math.floor(Math.log2(Math.max(bx1 - bx0, by1 - by0) / 8));
    /* Shift inside the current step so 20 frames stay inside one stepped box */
    const room0 = (Math.floor(bx0 / step) + 1) * step - bx0;
    const room1 = Math.ceil(bx1 / step) * step - bx1;
    const dx = (Math.min(room0, room1) * 0.8) / 20;
    expect(dx).toBeGreaterThan(0);

    const template = launchesInView()[0]!.spot;
    const sampleHours = valueOf(feed.launchHours(viewBox(), state.fullHour(NOON), state.chosen(), 1))!;
    const sampleHour = sampleHours.get(template.id)!;
    const yMid = (by0 + by1) / 2;
    const dense: Spot[] = [];
    const hourById = new Map<string, typeof sampleHour>();
    const margin = step * 2;
    for (let i = 0, x = bx0 - margin; x <= bx1 + margin; i++, x += dx * 1.5) {
      const id = `dense-${i}`;
      const at = [x, yMid] as const;
      dense.push({ ...template, id, name: `Dense ${i}`, at, ...latLon(at) });
      hourById.set(id, {
        ...sampleHour,
        lift: { ...sampleHour.lift, climb: 0.5 + ((i * 7) % 30) / 10, top: 2000 + ((i * 13) % 500) }
      });
    }
    const listCache = new Cache<string, readonly Spot[]>(20);
    const hourCache = new Cache<string, ReadonlyMap<string, typeof sampleHour>>(20);
    const denseLaunches = (box: Box): readonly Spot[] => {
      const inside = dense.filter(({ at }) => isInBox(box, at));
      return listCache.of(inside.map(({ id }) => id).join(), () => inside);
    };
    const denseFeed = changed({
      launches: box => ready(denseLaunches(box)),
      launchHours: box => {
        const inside = denseLaunches(box);
        const key = inside.map(({ id }) => id).join();
        return ready(hourCache.of(key, () => new Map(inside.map(({ id }) => [id, hourById.get(id)!]))));
      },
      airspace: () => ready([]),
      week: () => LOADING
    });
    use(denseFeed);
    await settle();

    const names = (): readonly string[] => launchesInView().map(({ spot }) => spot.id);
    const assessSpy = vi.spyOn(state, 'assessPin');
    const startIds = new Set<string>(names());
    const entered = new Set<string>();
    const left = new Set<string>();
    let laterCalls = 0;

    /* Bump version once so frame 1 is the first frame of this stepped box */
    invalidate();
    await settle();
    expect(assessSpy.mock.calls.length).toBeGreaterThan(0);
    assessSpy.mockClear();

    for (let frame = 1; frame < 20; frame++) {
      S.map.x += dx;
      await settle();
      laterCalls += assessSpy.mock.calls.length;
      const nowIds = names();
      for (const id of nowIds) if (!startIds.has(id)) entered.add(id);
      for (const id of startIds) if (!nowIds.includes(id)) left.add(id);
      /* launchesInView() order matches chosen first, then bestFirst on the currently visible launches */
      const inView = launchesInView();
      const chosenId = S.lastSite?.id ?? S.standIn?.id;
      const expected = [...inView]
        .sort((a, b) => Number(a.spot.id !== chosenId) - Number(b.spot.id !== chosenId) || state.bestFirst(a, b))
        .map(({ spot }) => spot.id);
      expect(nowIds).toEqual(expected);
      assessSpy.mockClear();
    }

    expect(entered.size).toBeGreaterThan(0);
    expect(left.size).toBeGreaterThan(0);
    expect(laterCalls).toBe(0);

    /* While hours are loading, each frame still assesses so airspace requests stay alive */
    use(
      changed({
        launches: box => ready(denseLaunches(box)),
        launchHours: () => LOADING,
        airspace: () => ready([]),
        week: () => LOADING
      })
    );
    await settle();
    assessSpy.mockClear();
    S.map.x += dx;
    await settle();
    expect(assessSpy.mock.calls.length).toBeGreaterThan(0);

    /* When launches overlay is switched off, dragging does not assess launches */
    use(denseFeed);
    await settle();
    S.map.launches = false;
    await settle();
    expect(launchesInView()).toEqual([]);
    assessSpy.mockClear();
    S.map.x += dx;
    await settle();
    expect(assessSpy).not.toHaveBeenCalled();

    assessSpy.mockRestore();
  });
});
