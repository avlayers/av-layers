/** The driver keeps the landing while the linked departure is outside the forecast. */
import { describe, expect, it, vi } from 'vitest';
import { clockAt, LOADING } from '@av/feed';
import { S } from '../src/core/state.ts';
import { tellMissed } from '../src/places/follow.ts';
import { linkTo } from '../src/share/send.ts';
import { changed, find, go, has, open, pass, settle, textOf, use } from './app.ts';
import { calmWeek } from './weather.ts';

describe('a pickup link', () => {
  const way = () => find('.pickup a').getAttribute('href');
  const pickupLink = () => new URL(linkTo({ toDriver: true })).search;
  const unavailable = () => {
    expect(textOf('.pickup-when')).toBe('Arrival unavailable');
    expect(has('.pickup-note, [data-act="send-driver"]')).toBe(false);
  };
  it.each([false, true])('keeps an out-of-range pickup at its destination, ground speed %s', async ground => {
    use(calmWeek());
    const share = vi.fn(async (_data: ShareData) => {});
    vi.stubGlobal('navigator', { share });
    await open('route', 'route-load:stubai', ...(ground ? ['route-ground'] : []), 'show:pickup');
    const link = pickupLink();
    const directions = way();
    const arrival = textOf('.pickup-when');
    await open(link);
    expect([way(), textOf('.pickup-when'), has('.pickup-note')]).toEqual([directions, arrival, true]);
    for (const day of [12, 20]) {
      await open(link.replaceAll('08-13T', `08-${day}T`));
      tellMissed();
      await pass(7000, 100);
      expect([S.message, way()]).toEqual([null, directions]);
      unavailable();
      await go('send-driver');
      expect(share).not.toHaveBeenCalled();
    }
    await go('shut', 'later:1', 'show:pickup', 'send-driver');
    expect(share).toHaveBeenCalledOnce();
    const { text, url } = share.mock.calls[0]![0];
    expect(text).toBe(`Pickup at Fulpmes, ${textOf('.pickup-when b')}`);
    expect(new URL(url!).searchParams.get('routeAt')).toBe('2026-08-13T12:00:00Z');
    await go('shut', 'later:-1', 'show:pickup');
    expect(textOf('.pickup-when')).toBe(arrival);
  });
  it('uses a precise pickup start once the time zone loads', async () => {
    await open('route', 'route-load:stubai', 'route-ground');
    S.t = 13.25;
    const link = pickupLink();
    const now = Date.UTC(2026, 7, 13, 20);
    use(changed({ clock: () => clockAt('Asia/Tokyo', now) }));
    await open(link);
    unavailable();
    use(changed({ clock: () => clockAt('Europe/Vienna', now) }));
    await settle();
    expect([S.t, textOf('.pickup-when b')]).toEqual([13.25, 'Thu 13, 14:30']);
  });
  it('keeps directions for an expired glide without checking reach against today', async () => {
    await open('open:elfer', 'glide');
    const [x, y] = S.site!.at;
    await go(`tap:${x + 8},${y - 8}`, 'show:pickup');
    const directions = way();
    const link = pickupLink();
    use(changed({ relief: () => LOADING }));
    await open(link.replace('08-13T', '08-12T'));
    expect(way()).toBe(directions);
    unavailable();
  });
  it('uses the linked date when it enters the forecast overnight', async () => {
    await open('route', 'route-load:stubai', 'route-ground');
    const beyond = pickupLink().replaceAll('08-13T', '08-20T');
    await open(beyond);
    unavailable();
    use(changed({ clock: () => clockAt('Europe/Vienna', Date.UTC(2026, 7, 14, 8)) }));
    await settle();
    expect(textOf('.pickup-when b')).toBe('Thu 20, 14:10');
  });
  it('allows a different plan at the same clock time', async () => {
    await open('route', 'route-load:stubai');
    await open(pickupLink().replaceAll('08-13T', '08-12T'));
    unavailable();
    await go('shut', 'route-load:rofan', 'show:pickup');
    expect(has('.pickup-when b')).toBe(true);
  });
});
