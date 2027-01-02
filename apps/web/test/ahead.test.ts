/** The hours of the map that load in advance (map/ahead.ts). */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, type Feed } from '@av/feed';
import { scaleOf } from '@av/pilot';
import { clockNow, endScrub, lastHour, S, scrubTo, startScrub, viewScale } from '@av/state/testing';
import { FREE_REACH, hoursAround, openingReach, SETTLE_MS } from '../src/map/ahead.ts';
import { mapStage } from '../src/map/stage.ts';
import { changed, DESKTOP, feed, find, NOON, open, pass, resize, settle, use } from './app.ts';
import { finger } from './hand.ts';

/** The hours at which the field of the layer is read, in the clock of the app, while `loads` holds each hour it returns loading for. */
async function asked(
  loads: (t: number) => boolean,
  fails: (t: number) => boolean = () => false,
  zoom = 11,
  from = NOON - 1
): Promise<() => number[]> {
  const hours = new Set<number>();
  const field: Feed['field'] = (id, ms, ...how) => {
    const t = clockNow().t(ms);
    if (t !== NOON) hours.add(t);
    if (fails(t)) return blank('failed');
    /* the hours on the screen load */
    return loads(t) && t !== NOON && t !== NOON - 1 ? LOADING : feed.field(id, ms, ...how);
  };
  await open('layer:climb');
  use(changed({ field }));
  S.map.k = scaleOf(zoom);
  S.t = NOON;
  await settle();
  S.t = from;
  await settle();
  hours.clear();
  S.t = NOON;
  await settle();
  return () => [...hours].toSorted((a, b) => a - b);
}
describe('the hours ahead', () => {
  it('admits a second mobile choice only after settling with room, even at the end of the week', async () => {
    await open();
    const ask = (t: number, settled: boolean, fits: boolean) => hoursAround(t, 1, 1, openingReach(settled, fits));
    const end = 6 * 24 + lastHour();
    for (const t of [NOON, end]) {
      const step = t === NOON ? [NOON + 1] : [];
      expect(ask(t, false, true)).toEqual(step);
      expect(ask(t, true, false)).toEqual(step);
      expect(ask(t, true, true)).toEqual([...step, t === NOON ? NOON + 24 : end - 24]);
    }
  });
  it('take turns nearest first: forward, the same hour on another day, back from the second turn', async () => {
    await open();
    const order = hoursAround(NOON, 1, 1, FREE_REACH);
    expect(order.slice(0, 7)).toEqual([NOON + 1, NOON + 24, NOON + 2, NOON + 48, NOON - 1, NOON + 3, NOON + 72]);
    const days = (step: 1 | -1, dayStep: 1 | -1, count: number) =>
      hoursAround(NOON + 24, step, dayStep, { forward: 0, back: 0, days: count });
    expect([days(-1, -1, 2), days(-1, 1, 1)]).toEqual([[NOON, NOON + 48], [NOON + 48]]);
  });
  it('load only the next hour until time and the map are still, then two at a time', async () => {
    const hours = await asked(() => true);
    expect(hours()).toEqual([NOON + 1]);
    await pass(SETTLE_MS);
    await settle();
    expect(hours()).toEqual([NOON + 1, NOON + 24]);
  });
  it('counts time waiting for the map as still and lets the week finish independently', async () => {
    await open('layer:climb');
    const hours = new Set<number>();
    let waiting = true;
    use(
      changed({
        week: () => LOADING,
        field(id, ms, ...how) {
          const t = clockNow().t(ms);
          if (t !== NOON) hours.add(t);
          return waiting || t !== NOON ? LOADING : feed.field(id, ms, ...how);
        }
      })
    );
    S.map.k = scaleOf(8.14);
    await settle();
    await pass(SETTLE_MS);
    expect([...hours]).toEqual([]);
    waiting = false;
    await settle();
    expect([...hours]).toEqual([NOON + 1, NOON + 24]);
    hours.clear();
    S.t += 24;
    await settle();
    await pass(SETTLE_MS);
    expect([...hours]).toEqual([NOON + 24]);
  });
  it('waits for the local clock before treating a linked day as the opening selection', async () => {
    await open('layer:climb');
    const hours = new Set<number>();
    const field: Feed['field'] = (id, ms, ...how) => {
      const t = clockNow().t(ms);
      if (t !== S.t) hours.add(t);
      return feed.field(id, ms, ...how);
    };
    S.map.k = scaleOf(8.14);
    use(changed({ field, clock: place => ({ ...feed.clock(place), lack: LOADING }) }));
    await settle();
    await pass(SETTLE_MS);
    expect([...hours]).toEqual([]);
    S.t += 24;
    use(changed({ field }));
    await settle();
    await pass(SETTLE_MS);
    await settle();
    expect([...hours]).toEqual([S.t + 1, S.t + 24]);
  });
  it.each(['pan', 'scrub'])('stop starting new reads while holding a %s without a page update', async gesture => {
    resize(DESKTOP);
    const reads = vi.fn(() => true);
    await asked(t => t > NOON && reads());
    if (gesture === 'pan') await pass(SETTLE_MS + 100);
    expect(reads).toHaveBeenCalled();
    reads.mockClear();
    const begin = vi.spyOn(feed, 'beginDraw');
    const end = vi.spyOn(feed, 'endDraw');
    const draws = () => [begin.mock.calls.length, end.mock.calls.length];
    const hand = finger(mapStage()!.el);
    if (gesture === 'pan') hand.down(400, 300).to(430, 300);
    else {
      startScrub();
      scrubTo(0, NOON + 0.1);
    }
    await pass(100);
    const first = draws();
    if (gesture === 'pan') hand.to(450, 300);
    else scrubTo(0, NOON + 0.2);
    await pass(SETTLE_MS);
    if (gesture === 'pan') hand.up();
    else endScrub();
    /* A pan retires the old view. A drag can still use the pending hour. */
    expect(first).toEqual(gesture === 'pan' ? [1, 1] : [0, 0]);
    expect(draws()).toEqual(first);
    expect(reads).not.toHaveBeenCalled();
    await pass(SETTLE_MS + 200);
    expect(reads).toHaveBeenCalled();
  });
  it('leave a drag to the selected wind and resume in the direction of release', async () => {
    resize(DESKTOP);
    const hours = new Set<number>();
    let loaded = false;
    use(
      changed({
        wind(height, ms, ...how) {
          const hour = clockNow().t(ms);
          hours.add(hour);
          if (hour === NOON + 1 && !loaded) return LOADING;
          return feed.wind(height, ms, ...how);
        }
      })
    );
    await open('over:wind');
    const trails = find('[data-sheet=flow]');
    hours.clear();
    startScrub();
    scrubTo(0, NOON - 1);
    await settle();
    scrubTo(0, NOON);
    await pass(SETTLE_MS + 100);
    expect([...hours]).toEqual([NOON - 1, NOON]);
    expect(trails.hidden).toBe(false);

    scrubTo(0, NOON + 1);
    await pass(SETTLE_MS + 100);
    expect(trails.hidden).toBe(true);
    loaded = true;
    await settle();
    expect(trails.hidden).toBe(false);
    expect([...hours]).toEqual([NOON - 1, NOON, NOON + 1]);
    endScrub();
    await settle();
    expect(hours.has(NOON + 2)).toBe(true);
  });
  it('keep a fixed window even when nearby hours are cached', async () => {
    const hours = await asked(t => t === NOON + 1);
    await pass(SETTLE_MS);
    await settle();
    expect(hours().length).toBe(FREE_REACH.forward + FREE_REACH.back + FREE_REACH.days);
  });
  it('end at a failure until the hour or the map changes', async () => {
    const hours = await asked(
      () => false,
      t => t === NOON + 1
    );
    await pass(SETTLE_MS);
    await settle();
    expect(hours()).toEqual([NOON + 1]);
  });
  it('are one at a time on a mobile link', async () => {
    Object.assign(navigator, { connection: { type: 'cellular' } });
    try {
      const hours = await asked(() => true);
      await pass(SETTLE_MS);
      await settle();
      expect(hours()).toEqual([NOON + 1]);
    } finally {
      Reflect.deleteProperty(navigator, 'connection');
    }
  });
  it('warm the adjoining hours and the same hour on another day when zoomed out', async () => {
    const hours = await asked(() => false, undefined, 8.14, NOON - 4);
    expect(hours()).toEqual([NOON + 1]);
    await pass(SETTLE_MS);
    await settle();
    expect(hours()).toEqual([NOON - 1, NOON + 1, NOON + 24]);
  });
  it('never warms a whole second day while stepping through a wide view', async () => {
    const hours = await asked(() => false, undefined, 8.14);
    await pass(SETTLE_MS);
    await settle();
    expect(hours()).toEqual([NOON + 1]);
  });
  it.each(['cellular', 'wifi'])('stays on a day comparison without loading a third day on %s', async type => {
    Object.assign(navigator, { connection: { type } });
    const hours = await asked(() => false, undefined, 8.14, NOON + 24);
    await pass(SETTLE_MS);
    await settle();
    expect(hours()).toEqual([]);
  });
  it('keeps an hour comparison inside the two displayed hours', async () => {
    const hours = await asked(() => false, undefined, 8.14);
    S.t = NOON - 1;
    await settle();
    await pass(SETTLE_MS);
    await settle();
    expect(hours()).toEqual([NOON - 1, NOON + 1]);
  });
  it('warms the next chronological hour after a jump to an earlier hour on mobile', async () => {
    Object.assign(navigator, { connection: { type: 'cellular' } });
    const hours = await asked(() => false, undefined, 8.14, NOON + 4);
    await pass(SETTLE_MS);
    await settle();
    expect(hours()).toEqual([NOON + 1]);
  });
  it('keeps one direction when a drag returns to its starting hour on a metered link', async () => {
    Object.assign(navigator, { connection: { type: 'cellular' } });
    try {
      const hours = await asked(() => true, undefined, 8.14);
      startScrub();
      scrubTo(0, NOON + 1);
      await settle();
      scrubTo(0, NOON);
      await settle();
      endScrub();
      await pass(SETTLE_MS + 100);
      expect(hours()).toEqual([NOON + 1]);
    } finally {
      Reflect.deleteProperty(navigator, 'connection');
    }
  });
  it('keep wide views to the next hour on a mobile link', async () => {
    Object.assign(navigator, { connection: { type: 'cellular' } });
    try {
      const hours = await asked(() => false, undefined, 9, NOON - 4);
      expect(viewScale()).toBe(scaleOf(9));
      await pass(SETTLE_MS);
      await settle();
      expect(hours()).toEqual([NOON + 1]);
    } finally {
      Reflect.deleteProperty(navigator, 'connection');
    }
  });
  it('do not load when saving data', async () => {
    Object.assign(navigator, { connection: { saveData: true } });
    try {
      const hours = await asked(() => true);
      await pass(SETTLE_MS);
      await settle();
      expect(hours()).toEqual([]);
    } finally {
      Reflect.deleteProperty(navigator, 'connection');
    }
  });
});
