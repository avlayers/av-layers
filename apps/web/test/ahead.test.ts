/** The hours of the map that load in advance (map/ahead.ts). */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, type Feed } from '@av/feed';
import { scaleOf } from '@av/pilot';
import { clockNow, endScrub, S, scrubTo, startScrub, viewScale } from '@av/state/testing';
import { FREE_REACH, hoursAround, SETTLE_MS } from '../src/map/ahead.ts';
import { mapStage } from '../src/map/stage.ts';
import { changed, DESKTOP, feed, find, NOON, open, pass, resize, settle, use } from './app.ts';
import { finger } from './hand.ts';

/** The hours at which the field of the layer is read, in the clock of the app, while `loads` holds each hour it returns loading for. */
async function asked(
  loads: (t: number) => boolean,
  fails: (t: number) => boolean = () => false,
  zoom = 11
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
  S.t = NOON - 1;
  await settle();
  hours.clear();
  S.t = NOON;
  await settle();
  return () => [...hours].toSorted((a, b) => a - b);
}
describe('the hours ahead', () => {
  it('take turns nearest first: forward, the same hour on another day, back from the second turn', async () => {
    await open();
    const order = hoursAround(NOON, 1, 1, FREE_REACH.days);
    expect(order.slice(0, 7)).toEqual([
      ['forward', NOON + 1],
      ['days', NOON + 24],
      ['forward', NOON + 2],
      ['days', NOON + 48],
      ['back', NOON - 1],
      ['forward', NOON + 3],
      ['days', NOON + 72]
    ]);
    const days = (step: 1 | -1, dayStep: 1 | -1, count: number) =>
      hoursAround(NOON + 24, step, dayStep, count).flatMap(([queue, h]) => (queue === 'days' ? [h] : []));
    expect([days(-1, -1, 2), days(-1, 1, 1)]).toEqual([[NOON, NOON + 48], [NOON + 48]]);
  });
  it('load only the next hour until time and the map are still, then two at a time', async () => {
    const hours = await asked(() => true);
    expect(hours()).toEqual([NOON + 1]);
    await pass(SETTLE_MS);
    await settle();
    expect(hours()).toEqual([NOON + 1, NOON + 24]);
  });
  it.each(['pan', 'scrub'])('retire pending hours once during a held %s without a page update', async gesture => {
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
    expect(first).toEqual([1, 1]);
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
  it('count only hours that have to load', async () => {
    const hours = await asked(t => t === NOON + 1);
    await pass(SETTLE_MS);
    await settle();
    expect(hours().length).toBeGreaterThan(FREE_REACH.forward + FREE_REACH.back + FREE_REACH.days);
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
  it('are only the next hour far out', async () => {
    const hours = await asked(() => true, undefined, 9);
    expect(viewScale()).toBe(scaleOf(9));
    await pass(SETTLE_MS);
    await settle();
    expect(hours()).toEqual([NOON + 1]);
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
