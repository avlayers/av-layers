/** The page for the driver: its landing, chosen in a glide, and kept while the linked departure is outside the forecast. */
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { blank, clockAt, LOADING, mapReading, ready, type Feed } from '@av/feed';
import { bareSpot, kmh, xy } from '@av/pilot';
import * as state from '@av/state';
import { S } from '@av/state/testing';
import { tellMissed } from '../src/places/follow.ts';
import { linkTo } from '../src/share/send.ts';
import { writeBack } from '../src/shell/writeback.ts';
import { changed, find, go, has, open, pass, root, settle, tap, textOf, use } from './app.ts';
import { calmWeek } from './weather.ts';

describe('a pickup link', () => {
  const way = () => find('.pickup a').getAttribute('href');
  const pickupLink = () => new URL(linkTo({ toDriver: true })!).search;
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
  it.each([
    { day: 13, origin: 'Lisbon' },
    { day: 20, origin: 'Lisbon' },
    { day: 20, origin: 'Madrid' }
  ])(
    'keeps the departure instant across the Spanish border on August $day from $origin time',
    async ({ day, origin }) => {
      const at = (hour: number) => {
        const now = Date.UTC(2026, 7, 13, hour, 30);
        use(changed({ clock: ({ lat }) => clockAt(lat > 42.1 ? 'Europe/Madrid' : 'Europe/Lisbon', now) }));
      };
      at(21);
      await open('route');
      const north = origin === 'Lisbon';
      S.route.points = north ? [xy(42.02, -8.69), xy(42.46, -8.72)] : [xy(42.18, -8.69), xy(41.74, -8.72)];
      S.route.overGround = true;
      [S.map.x, S.map.y] = xy(north ? 42.24 : 41.96, -8.72);
      S.t = north ? 12 : 13;
      await settle();
      const link = pickupLink().replaceAll('08-13T', `08-${day}T`);
      await open(link);
      if (day === 20) {
        unavailable();
        at(22);
        await settle();
        if (north) {
          unavailable();
          at(23);
          await settle();
        }
      }
      expect(textOf('.pickup-when b')).toContain(`Thu ${day}`);
      expect(new URLSearchParams(pickupLink()).get('routeAt')).toBe(`2026-08-${day}T11:00:00Z`);
      await go('shut', 'later:1', 'show:pickup');
      expect(new URLSearchParams(pickupLink()).get('routeAt')).toBe(`2026-08-${day}T12:00:00Z`);
    }
  );
  it.each([
    { landing: 42.46, pending: true, shown: 'Thu 13, 14:30 14:00–15:00', zone: '' },
    { landing: 42.46, shown: 'Thu 13, 14:30 14:00–15:00 GMT+1', zone: ' GMT+1' },
    { landing: 41.74, shown: 'Thu 13, 13:30 13:10–14:10', zone: '' }
  ])(
    'names the departure zone only for a landing across the Spanish border: $shown',
    async ({ landing, pending, shown, zone }) => {
      const share = vi.fn(async (_data: ShareData) => {});
      vi.stubGlobal('navigator', { share });
      const now = Date.UTC(2026, 7, 13, 8);
      const start = clockAt('Europe/Lisbon', now);
      const end = pending ? { ...start, lack: LOADING } : clockAt('Europe/Madrid', now);
      use(changed({ clock: ({ lat }) => (lat > 42.1 ? end : start) }));
      await open('route');
      S.route.points = [xy(42.02, -8.69), xy(landing, -8.72)];
      S.route.overGround = true;
      S.t = 12;
      await go('show:pickup', 'send-driver');
      expect(textOf('.pickup-when')).toBe(shown);
      expect(share.mock.calls[0]![0].text).toBe(
        `Pickup at ${textOf('.pickup h2')}, ${textOf('.pickup-when b')}${zone}`
      );
      await open(pickupLink());
      expect(textOf('.pickup-when')).toBe(shown);
    }
  );
  it('shows the arrival that a driver link states until the departure changes', async () => {
    const share = vi.fn(async (_data: ShareData) => {});
    vi.stubGlobal('navigator', { share });
    const sentArrival = async () => {
      await go('send-driver');
      return new URL(share.mock.calls.at(-1)![0].url!).searchParams.get('routeArrive');
    };
    await open('route', 'route-load:stubai', 'show:pickup');
    const own = textOf('.pickup-when b');
    await open(`${pickupLink()}&routeArrive=2026-08-13T15:41Z`);
    expect([textOf('.pickup-when b'), find('.pickup-when').dataset['hold']]).toEqual([
      'Thu 13, 17:40',
      'Landing, as sent'
    ]);
    expect(await sentArrival()).toBe('2026-08-13T15:41Z');
    await go('later:1', 'later:-1');
    expect([textOf('.pickup-when b'), await sentArrival()]).toEqual([own, null]);
    await open(`${pickupLink()}&routeArrive=2026-08-13T11:00Z`);
    expect(textOf('.pickup-when b')).toBe(own);
  });
  it('keeps the destination while the departure clock is missing and shares the stated instant once it loads', async () => {
    const share = vi.fn(async (_data: ShareData) => {});
    vi.stubGlobal('navigator', { share });
    await open('route', 'route-load:stubai', 'route-ground', 'show:pickup');
    const directions = way();
    const link = `${pickupLink()}&routeArrive=2026-08-13T15:41Z`;
    const now = Date.UTC(2026, 7, 13, 8);
    for (const lack of [LOADING, blank('failed')]) {
      use(changed({ clock: () => ({ ...clockAt('America/New_York', now), lack }) }));
      await open(link);
      expect(way()).toBe(directions);
      unavailable();
      await go('send-driver');
      expect(share).not.toHaveBeenCalled();
    }
    use(changed({ clock: () => clockAt('Europe/Vienna', now) }));
    await settle();
    expect(textOf('.pickup-when b')).toBe('Thu 13, 17:40');
    await go('send-driver');
    const { text, url } = share.mock.calls[0]![0];
    expect(text).toContain('Thu 13, 17:40');
    expect(new URL(url!).searchParams.get('routeArrive')).toBe('2026-08-13T15:41Z');
  });
  it('allows a different plan at the same clock time', async () => {
    await open('route', 'route-load:stubai');
    await open(pickupLink().replaceAll('08-13T', '08-12T'));
    unavailable();
    await go('shut', 'route-load:rofan', 'show:pickup');
    expect(has('.pickup-when b')).toBe(true);
  });
  it('sends a time once the wind on the way has loaded, and marks one without wind', async () => {
    const share = vi.fn(async (_data: ShareData) => {});
    vi.stubGlobal('navigator', { share });
    const sent = async (doors: Partial<Feed> = {}): Promise<readonly unknown[]> => {
      use(changed(doors));
      await open('route', 'route-load:stubai', 'show:pickup', 'send-driver');
      const text = share.mock.calls.at(-1)?.[0].text;
      share.mockClear();
      return [has('[data-act=send-driver]:disabled'), text];
    };
    expect(await sent({ along: () => LOADING })).toEqual([true, undefined]);
    expect(await sent({ launches: () => LOADING })).toEqual([true, undefined]);
    expect(await sent()).toEqual([false, `Pickup at Fulpmes, ${textOf('.pickup-when b')}`]);
    expect(await sent({ along: () => blank('offline') })).toEqual([
      false,
      expect.stringMatching(/:\d0, without wind$/)
    ]);
  });
  it.each([LOADING, blank('failed')])(
    'sends the selected glide pin when its own terrain read is $state',
    async spot => {
      const share = vi.fn(async (_data: ShareData) => {});
      vi.stubGlobal('navigator', { share });
      const wind = calmWeek({ from: 270, speed: 25, gust: kmh(25) });
      use(changed({ launches: () => ready([]), spot: () => spot }, wind));
      await open('?site=47.09860,11.32430', 'glide', 'tap:195912,129480', 'glide-tune', 'show:share', 'show:pickup');
      expect(textOf('.pickup-when b')).toContain('13:10');
      expect(find<HTMLButtonElement>('[data-act=send-driver]').disabled).toBe(false);
      await tap('[data-act=send-driver]');
      expect(share).toHaveBeenCalledOnce();
      const { text, url } = share.mock.calls[0]![0];
      expect(text).toContain('13:10');
      const query = new URL(url!).searchParams;
      expect(query.get('glide')).toBe('47.09860,11.32430');
      expect(query.get('glidePolar')?.split(',')[2]).toBe('10');
      expect(query.get('driver')).toBe('1');
    }
  );

  it.each(['pin pending', 'pin ready', 'already open'])(
    'keeps a known closure and waits for both the launch list and the departure clock (%s)',
    async phase => {
      const share = vi.fn(async (_data: ShareData) => {});
      vi.stubGlobal('navigator', { share });
      const wind = calmWeek({ from: 270, speed: 25, gust: kmh(25) });
      const closed = bareSpot({
        kind: 'launch',
        name: 'Elfer (Closed)',
        area: '',
        id: '47.09860,11.32430',
        lat: 47.0986,
        lon: 11.3243
      });
      const resolved = changed(
        { launches: () => ready([]), spot: phase === 'pin pending' ? () => LOADING : wind.spot },
        wind
      );
      use(phase === 'already open' ? resolved : changed({ launches: () => LOADING }, wind));
      await open();
      S.saved = [closed];
      await go('?site=47.09860,11.32430', 'glide', 'tap:195912,129480', 'glide-tune', 'show:share', 'show:pickup');
      const directions = way();
      if (phase !== 'already open') {
        expect(find<HTMLButtonElement>('[data-act=send-driver]').disabled).toBe(true);
        await tap('[data-act=send-driver]');
        expect(share).not.toHaveBeenCalled();
        expect(linkTo({ toDriver: true })).toBeNull();
      }
      const lack = phase === 'pin pending' ? LOADING : blank('failed');
      use(changed({ clock: place => ({ ...wind.clock(place), lack }) }, resolved));
      await settle();
      expect(S.glide.from?.spot?.closed).toBe(true);
      expect(way()).toBe(directions);
      unavailable();
      await go('send-driver');
      expect(share).not.toHaveBeenCalled();
      use(resolved);
      await settle();
      expect(find<HTMLButtonElement>('[data-act=send-driver]').disabled).toBe(false);
      await tap('[data-act=send-driver]');
      expect(share).toHaveBeenCalledOnce();
    }
  );

  it.each(['late', 'listed', 'edited'])(
    'keeps a tow field pending through terrain failure and retries without replacing a height edit (%s)',
    async phase => {
      const wind = calmWeek();
      const site = '47.96510,11.77130';
      const failed = changed(
        {
          launches: box => mapReading(wind.launches(box), rows => rows.map(bareSpot)),
          relief: () => blank('failed'),
          retry: () => use(wind)
        },
        wind
      );
      use(phase === 'late' ? changed({ launches: () => LOADING }, wind) : failed);
      await open(`?site=${site}`);
      const original = location.href;
      onTestFinished(() => history.replaceState(history.state, '', original));
      onTestFinished(writeBack(root, null));
      await go('glide');
      expect(linkTo({ toDriver: true })).toBeNull();
      use(failed);
      await settle();
      await pass(500);
      expect(linkTo({ toDriver: true })).toBeNull();
      expect(location.href).toBe(original);
      if (phase === 'edited') await go('dial:startHeight,3');
      const expected = phase === 'edited' ? S.glide.startHeight : 400;
      if (phase === 'edited') expect(expected).toBeGreaterThan(10);
      await tap('.nothing [data-act=retry]');
      await pass(500);
      expect(S.glide.startHeight).toBe(expected);
      for (const address of [location.search, pickupLink()]) {
        const params = new URLSearchParams(address);
        expect(params.get('glide')).toBe(site);
        expect(params.get('glidePolar')?.split(',')[2]).toBe(String(expected));
      }
    }
  );

  it.each(['missing', 'failed', 'waiting', 'known', 'still', 'area', 'path'])(
    'reports the wind used along a glide to the driver (%s)',
    async mode => {
      const share = vi.fn(async (_data: ShareData) => {});
      vi.stubGlobal('navigator', { share });
      const wind = calmWeek({ from: 270, speed: 25, gust: kmh(25) });
      const failed = () => blank('failed');
      const changes: Record<string, Partial<Feed>> = {
        path: { week: failed },
        area: { along: failed },
        failed: { along: failed, winds: failed },
        waiting: { along: () => LOADING },
        missing: { along: () => ready({ at: () => null }) }
      };
      use(changed(changes[mode] ?? {}, wind));
      await open('open:elfer', 'glide', 'tap:195912,129480', 'glide-tune');
      if (mode === 'path') expect(find('[data-act=glide-wind]').getAttribute('aria-label')).toMatch(/^(Head|Tail)wind/);
      if (mode === 'still') await go('glide-wind');
      await go('show:pickup', 'send-driver');
      if (mode === 'missing' || mode === 'failed') {
        unavailable();
        expect(way()).toBeTruthy();
        expect(share).not.toHaveBeenCalled();
        return;
      }
      if (mode === 'waiting') {
        expect(has('[data-act=send-driver]:disabled')).toBe(true);
        expect(share).not.toHaveBeenCalled();
        return;
      }
      const known = mode !== 'still';
      expect(find('.pickup-when').dataset['hold']).toBe(
        known ? 'Landing, with forecast wind' : 'Landing, without wind'
      );
      expect(share.mock.calls[0]![0].text?.endsWith(', without wind')).toBe(!known);
    }
  );
  describe('with a landing chosen in a glide whose code loads', () => {
    /** Choose a landing runs `name` instead of the glide: a part that runs the glide once `part` has loaded. */
    const choose = async (name: string, part: () => Promise<void>): Promise<void> => {
      const act = state.act;
      const lazy = name as state.CommandName;
      state.defineLazy([lazy], () => part().then(() => state.define({ [lazy]: () => act('glide') })));
      const loading = vi
        .spyOn(state, 'act')
        .mockImplementation(text => act(text === 'glide' ? (lazy as state.Command) : text));
      await open('open:elfer', 'show:pickup');
      await tap('.pickup .button');
      loading.mockRestore();
    };
    const goal = async (): Promise<readonly unknown[]> => {
      const [x, y] = S.site!.at;
      await go(`tap:${x + 8},${y - 8}`);
      return [S.pane, S.full];
    };
    it('opens the page again on a slow connection', async () => {
      let arrive = (): void => {};
      const part = new Promise<void>(done => {
        arrive = done;
      });
      await choose('slow-glide', () => part);
      expect([S.pane, S.full]).toEqual(['launch', 'pickup']);
      arrive();
      await settle();
      expect(await goal()).toEqual(['glide', 'pickup']);
    });
    it('forgets it when that code does not load', async () => {
      await choose('failed-glide', () => Promise.reject(new Error('offline')));
      expect(S.message?.words).toBe('Not loaded');
      await go('glide');
      expect(await goal()).toEqual(['glide', null]);
    });
  });
});

describe('a shared link whose day is over', () => {
  it('names the day that is shown, which is tomorrow after dark', async () => {
    const link = '?site=47.09860,11.32430&t=2026-08-10T11:00:00Z&sent=2026-08-09T18:00Z';
    for (const [hour, shown] of [
      [10, 'today'],
      [20, 'Fri 14']
    ] as const) {
      await open();
      /* the hour in UTC of Thu 13, so noon and 22:00 in Vienna */
      use(changed({ clock: () => clockAt('Europe/Vienna', Date.UTC(2026, 7, 13, hour)) }));
      S.t = state.startHour(false);
      await go(link);
      expect(textOf('.shared .pickup-note')).toBe(`Mon 10 is over. Showing ${shown}`);
    }
  });
});
