/** The map time and visible wind while playing the forecast. */
import { describe, expect, it } from 'vitest';
import { blank, LOADING, ready } from '@av/feed';
import { clockNow, firstHour, lastHour, msOf, pickDay, S, shownT, stopPlay } from '@av/state/testing';
import { changed, DESKTOP, feed, find, go, nameOf, NOON, open, pass, resize, saveData, settle, use } from './app.ts';

describe('wind during map Play', () => {
  it('redraws when a press on the current day stops Play between hours', async () => {
    resize(DESKTOP);
    await open('over:wind');
    S.hasNoMotion = false;
    S.t = NOON;
    await settle();
    const marker = (): string => find('.weekline-days').style.getPropertyValue('--marker');
    const selected = marker();
    await go('play');
    await pass(80);
    expect(marker()).not.toBe(selected);
    expect(nameOf('[data-act=play]')).toBe('Stop');
    stopPlay();
    await pass(50);
    expect([marker(), nameOf('[data-act=play]')]).toEqual([selected, 'Play']);
  });
  it('waits at the last visible hour through a slow read, then rolls directly into the first morning wind', async () => {
    await open('over:wind');
    S.t = lastHour();
    const morning = 24 + firstHour();
    let loaded = false;
    const asked = new Set<number>();
    use(
      changed({
        wind(height, ms, ...how) {
          const hour = clockNow().t(ms);
          asked.add(hour);
          const reading = feed.wind(height, ms, ...how);
          if (hour > morning) return LOADING;
          if (hour === morning && !loaded && reading.state === 'ready') return ready(reading.value, LOADING);
          return reading;
        }
      })
    );
    await go('play');
    await pass(2500);
    expect([S.play, S.t, shownT()]).toEqual([true, lastHour(), lastHour()]);
    expect([...asked].toSorted((a, b) => a - b)).toEqual([lastHour(), morning]);
    loaded = true;
    await settle();
    await pass(1000);
    expect([S.play, S.t, shownT()]).toEqual([true, morning, morning]);
    expect(asked.has(morning - 1)).toBe(false);
    expect(asked.has(lastHour() + 1)).toBe(false);
    await go('play');
    use(feed);
    await pass(1000);
    expect([S.play, S.t, shownT()]).toEqual([false, morning, morning]);
  });

  it.each(['failed', 'outside', 'offline', 'loading'] as const)(
    'stops on %s wind before changing the hour',
    async state => {
      await open('over:wind');
      use(
        changed({
          wind(height, ms, ...how) {
            if (ms === msOf(NOON)) return feed.wind(height, ms, ...how);
            return state === 'loading' ? LOADING : blank(state);
          }
        })
      );
      await go('play');
      await pass(state === 'loading' ? 5200 : 200, 100);
      expect([S.play, S.t, shownT()]).toEqual([false, NOON, NOON]);
    }
  );

  it('waits for only the requested wind in data saver and gives a manual step priority', async () => {
    saveData();
    await open('over:wind', 'layer:climb');
    const winds = new Set<number>();
    const fields = new Set<number>();
    use(
      changed({
        wind(height, ms, ...how) {
          winds.add(clockNow().t(ms));
          return ms === msOf(NOON) ? feed.wind(height, ms, ...how) : LOADING;
        },
        field(id, ms, ...how) {
          fields.add(clockNow().t(ms));
          return feed.field(id, ms, ...how);
        }
      })
    );
    await go('play');
    await pass(1000);
    expect([S.play, shownT()]).toEqual([true, NOON]);
    expect([...winds]).toEqual([NOON, NOON + 1]);
    expect([...fields]).toEqual([NOON]);
    await go('later:-1');
    expect([S.play, shownT()]).toEqual([false, NOON - 1]);
  });

  it.each(['day:2', 'day-by:1', 'now', 'pick'] as const)(
    'keeps a manual %s after a late wind arrives',
    async command => {
      await open('over:wind');
      use(changed({ wind: () => LOADING }));
      await go('play');
      await pass(500);
      expect(S.play).toBe(true);
      if (command === 'pick') pickDay(0.5);
      else await go(command);
      const selected = S.t;
      use(feed);
      await pass(1500);
      expect([S.play, S.t, shownT()]).toEqual([false, selected, selected]);
    }
  );

  it('advances at the original rate on hits', async () => {
    await open('over:wind', 'play');
    await pass(900);
    expect(shownT()).toBeCloseTo(NOON + 2.1, 0);
    await go('play');
  });
});
