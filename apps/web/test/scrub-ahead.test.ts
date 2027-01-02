/** Motion-time prediction for the selected layers of the time bar. */
import { describe, expect, it } from 'vitest';
import { LOADING, mapReading, type Feed } from '@av/feed';
import { scaleOf } from '@av/pilot';
import { clockNow, endScrub, firstHour, holdDays, lastHour, pickDay, S, scrubTo, startScrub } from '@av/state/testing';
import { scrubHours } from '../src/map/ahead.ts';
import { changed, DESKTOP, feed, NOON, open, pass, resize, settle, use } from './app.ts';

/** Inspect only work issued through the background pass, including the overlay ids. */
function predictions(options: Partial<Feed> = {}, includeRetained = true) {
  let hidden = false;
  const requests = new Set<string>();
  use(
    changed({
      ...options,
      ahead(read, _pass, mode) {
        hidden = includeRetained || mode !== 'keep';
        try {
          return read();
        } finally {
          hidden = false;
        }
      },
      field(id, ms, ...args) {
        if (hidden) requests.add(`${id}/${clockNow().t(ms)}`);
        return (options.field ?? feed.field)(id, ms, ...args);
      },
      wind(height, ms, ...args) {
        if (hidden) requests.add(`wind-${height.kind}/${clockNow().t(ms)}`);
        return (options.wind ?? feed.wind)(height, ms, ...args);
      }
    })
  );
  return () => {
    const reads = [...requests];
    requests.clear();
    return reads;
  };
}

describe('preparing the next part of a drag', () => {
  it('steps across selectable hours, including a held past day and no intervening night', async () => {
    await open();
    expect(scrubHours(10.2, 'hour', 1, false, 0)).toEqual([12, 9]);
    expect(scrubHours(10.2, 'hour', 1, true, 0)).toEqual([12, 13]);
    expect(scrubHours(10.6, 'hour', -1, true, 0)).toEqual([9, 8]);
    expect(scrubHours(lastHour(), 'hour', 1, true, -1)).toEqual([24 + firstHour(), 25 + firstHour()]);
    expect(scrubHours(firstHour(), 'hour', -1, false, -1)).toEqual([lastHour() - 24, firstHour() + 1]);
    expect(scrubHours(10.25, 'day', -1, false, -1)).toEqual([10.25 - 24, 10.25 + 24]);
    expect(scrubHours(10.25, 'day', -1, false, 0)).toEqual([10.25 + 24]);
    expect(scrubHours(10, 'day', 1, true, 0)).toEqual([34, 58]);
  });
  it.each(['surface', 'top'] as const)(
    'queues the next hour and day while native %s wind and rain load',
    async kind => {
      Object.assign(navigator, { connection: { type: 'cellular' } });
      await open('layer:top', 'over:wind', 'over:rain');
      S.map.k = scaleOf(11);
      S.map.height = { kind };
      const take = predictions({
        canCompare: true,
        wind: () => ({ state: 'loading', compact: true }),
        field: () => LOADING
      });
      await settle();
      expect(take()).toEqual(['top/14', `wind-${kind}/14`, 'top/37', `wind-${kind}/37`]);
    }
  );
  it.each([
    ['phone', { w: 390, h: 844 }, 4],
    ['desktop', DESKTOP, 0]
  ] as const)('on Wi-Fi starts neighbours before the selected hour only on a %s', async (_, size, count) => {
    Object.assign(navigator, { connection: { type: 'wifi' } });
    resize(size);
    await open('layer:top', 'over:wind');
    S.map.k = scaleOf(11);
    S.map.height = { kind: 'top' };
    const take = predictions({
      canCompare: true,
      wind: () => ({ state: 'loading', compact: true }),
      field: () => LOADING
    });
    await settle();
    expect(take()).toHaveLength(count);
  });
  it.each([true, false])('bounds mobile compact reads to comparison room (%s)', async canCompare => {
    Object.assign(navigator, { connection: { type: 'cellular' } });
    await open('layer:top', 'over:wind', 'over:rain');
    S.map.k = scaleOf(11);
    S.map.height = { kind: 'top' };
    const take = predictions({
      canCompare: false,
      canPrime: canCompare,
      wind: (...args) => mapReading(feed.wind(...args), wind => ({ ...wind, compact: true })),
      field: (id, ...args) => (id === 'rain' ? LOADING : feed.field(id, ...args))
    });
    await settle();
    const reads = take();
    expect(reads.some(read => read.startsWith('rain/'))).toBe(false);
    expect(reads.filter(read => read.startsWith('wind-'))).toEqual(
      (canCompare ? [14, 37, 15, 61, 16, 17, 12, 18] : [14]).map(t => `wind-top/${t}`)
    );
  });
  it.each([true, false])('only looks through a ready next day on the first compact step (ready %s)', async ready => {
    await open('layer:top', 'over:wind');
    S.map.k = scaleOf(11);
    S.map.height = { kind: 'top' };
    const take = predictions(
      {
        canPrime: true,
        wind: (...args) =>
          !ready && clockNow().t(args[1]) === NOON + 48
            ? { state: 'loading', compact: true }
            : mapReading(feed.wind(...args), wind => ({ ...wind, compact: true }))
      },
      false
    );
    await settle();
    take();
    holdDays(true);
    try {
      pickDay(1.5 / 7);
      await pass(50);
      const reads = take();
      expect(reads).toContain(`wind-top/${NOON + 48}`);
      expect(reads.includes(`wind-top/${NOON + 72}`)).toBe(ready);
    } finally {
      holdDays(false);
    }
  });
  it('retains only the last two selected days while the next compact pair loads', async () => {
    Object.assign(navigator, { connection: { type: 'cellular' } });
    await open('layer:top', 'over:wind');
    S.map.k = scaleOf(11);
    S.map.height = { kind: 'top' };
    const take = predictions({ canCompare: true, wind: () => ({ state: 'loading', compact: true }) });
    await settle();
    take();
    holdDays(true);
    try {
      for (const day of [1, 2, 3]) {
        pickDay((day + 0.5) / 7);
        await pass(50);
        const reads = take();
        expect(reads).toContain(`wind-top/${NOON + 24 * (day - 1)}`);
        expect(reads).toContain(`wind-top/${NOON + 24 * (day + 1)}`);
        if (day === 3) {
          expect(reads).toContain(`wind-top/${NOON + 24}`);
          expect(reads).not.toContain(`wind-top/${NOON}`);
        }
      }
    } finally {
      holdDays(false);
    }
  });
  it('uses the current bracket, speed and reversal for only the selected colour and height', async () => {
    await open('layer:top', 'over:wind', 'over:rain');
    S.map.k = scaleOf(11);
    S.map.height = { kind: 'top' };
    S.hasNoMotion = false;
    const take = predictions();
    await settle();
    take();
    startScrub();
    try {
      scrubTo(0, NOON + 0.1);
      await pass(32);
      expect(take()).toEqual(['top/15', 'wind-top/15', 'top/12', 'wind-top/12']);
      scrubTo(0, NOON + 0.45);
      await pass(32);
      expect(take()).toEqual(['top/15', 'wind-top/15', 'top/16', 'wind-top/16']);
      scrubTo(0, NOON + 0.15);
      await pass(32);
      expect(take()).toEqual(['top/12', 'wind-top/12', 'top/11', 'wind-top/11']);
    } finally {
      endScrub();
    }
  });
  it('keeps the next morning out of a metered hour drag without comparison room', async () => {
    Object.assign(navigator, { connection: { type: 'cellular' } });
    await open('layer:climb');
    const take = predictions({ canCompare: false });
    await settle();
    take();
    startScrub();
    try {
      scrubTo(0, lastHour());
      await pass(32);
      expect(take()).toEqual([]);
    } finally {
      endScrub();
    }
  });
  it.each([true, false])('follows same-slot day changes on mobile with headroom %s', async canCompare => {
    Object.assign(navigator, { connection: { type: 'cellular' } });
    await open('layer:climb');
    const take = predictions({ canCompare });
    await settle();
    take();
    holdDays(true);
    try {
      for (const [day, next] of [
        [1, 2],
        [2, 3],
        [1, 0]
      ] as const) {
        pickDay((day + 0.5) / 7);
        await pass(50);
        expect(take()).toEqual(canCompare ? [`climb/${NOON + 24 * next}`] : []);
      }
    } finally {
      holdDays(false);
    }
  });
  it.each(['metered', 'wide', 'offline', 'saving'])('bounds requests while moving on %s', async mode => {
    Object.assign(navigator, {
      connection: { type: mode === 'metered' ? 'cellular' : 'wifi', saveData: mode === 'saving' }
    });
    await open('layer:climb');
    S.map.k = scaleOf(mode === 'wide' ? 8 : 11);
    const take = predictions({ online: mode !== 'offline' });
    await settle();
    take();
    startScrub();
    try {
      scrubTo(0, NOON + 1);
      await pass(60);
      expect(take()).toEqual(['metered', 'wide'].includes(mode) ? ['climb/15'] : []);
    } finally {
      endScrub();
    }
  });
});
