/** Links and shared pictures: the place, the time and the limits of the sender arrive, and the settings of the reader stay. */
import { describe, expect, it, vi } from 'vitest';
import { blank, clockAt, LOADING, mapReading, ready, type Reading } from '@av/feed';
import { bareSpot, encodePoints, isBare, kmh, latLon, UNITS, xy, type Limits, type Spot } from '@av/pilot';
import { LOOSE, STRICT } from '../../../packages/pilot/test/limits.ts';
import { clockNow, dayLabel, nowT } from '../src/core/clock.ts';
import { limitsNow, verdictAtLaunch } from '../src/core/limits.ts';
import { writeLink } from '../src/core/link/index.ts';
import { glideWing, S } from '../src/core/state.ts';
import { tellMissed } from '../src/places/follow.ts';
import { linkTo, sendLink } from '../src/share/send.ts';
import { glideShot } from '../src/share/shot/glide.ts';
import { launchShot } from '../src/share/shot/launch.ts';
import { routeShot } from '../src/share/shot/route.ts';
import {
  changed,
  eachHour,
  feed,
  find,
  go,
  has,
  nameOf,
  open,
  said,
  settle,
  tap,
  textOf,
  textsOf,
  use,
  withHours
} from './app.ts';
import { STORM } from './weather.ts';

const ELFER = '?site=47.09860,11.32430';
const elfer = async (): Promise<Spot> => {
  await open('open:elfer');
  return S.site!;
};

describe('the place of a link', () => {
  const launchesAre = (launches: Reading<readonly Spot[]>): void =>
    use(
      changed({
        launches: view =>
          launches.state === 'ready' ? mapReading(feed.launches(view), all => [...launches.value, ...all]) : launches
      })
    );
  it('is the launch at exactly this position', async () => {
    const one = await elfer();
    /* 30 m to the north, with wind from behind */
    const [lat, lon] = [one.lat + 0.0003, one.lon];
    const twin: Spot = { ...one, id: 'twin', lat, at: xy(lat, lon), sectors: [0, 0, 0, 0, 1, 2, 1, 0] };
    launchesAre(ready([one, twin]));
    for (const spot of [twin, one]) {
      await open(`?site=${spot.lat.toFixed(5)},${spot.lon.toFixed(5)}`);
      expect(S.site).toMatchObject({ id: spot.id, sectors: spot.sectors });
    }
  });
  it('is open at the height of the sender', async () => {
    await open(`${ELFER}&aloft=2650&view=windgram`);
    expect(textOf('.values b')).toMatch(/^2650/);
  });
  it('shows the linked number of days in the windgram', async () => {
    await open(`${ELFER}&view=windgram&span=3d`);
    expect(textsOf('.sky-names .day-name')).toEqual(['Thu 13', 'Fri 14', 'Sat 15']);
    await go(`${ELFER}&view=windgram&span=1d`);
    expect(nameOf('.sky-art')).toContain('Elfer, the day.');
  });
  it('waits for the launches around it, and does not close another pane when it has loaded', async () => {
    const one = await elfer();
    await open();
    launchesAre(LOADING);
    await go(ELFER);
    expect(S.site).toBeNull();
    launchesAre(blank('failed'));
    await settle();
    /* A failed list cannot rule out a closed launch here. */
    expect(S.site).toBeNull();
    launchesAre(ready([one]));
    await settle();
    expect(S.site?.id).toBe('elfer');
    await open();
    launchesAre(LOADING);
    await go(ELFER, 'board');
    launchesAre(ready([one]));
    await settle();
    expect([S.pane, S.site]).toEqual(['board', null]);
  });
  it('that is saved without its ground is completed for a list', async () => {
    const one = await elfer();
    await open();
    S.saved = [bareSpot({ id: 'mine', name: 'Mine', area: '', lat: one.lat + 0.01, lon: one.lon, kind: 'pin' })];
    await settle();
    expect(S.saved.every(isBare)).toBe(true);
    await go('board', 'list:saved');
    expect(S.saved).toMatchObject([{ id: 'mine', name: 'Mine', kind: 'pin', sectors: { length: 8 } }]);
  });
});

describe('the time of a link', () => {
  const inZone = (zone: string, now = Date.UTC(2026, 7, 13, 15)): void =>
    use(changed({ clock: () => clockAt(zone, now) }));
  /** 14:00 in Utah. */
  const UTAH = '?site=40.45740,-111.89670&t=2026-08-13T20:00Z';
  it('is the hour there once the time zones have loaded, unless the pilot has changed it', async () => {
    for (const [own, shown] of [
      [null, 14],
      [18, 10]
    ] as const) {
      await open();
      inZone('Europe/Vienna');
      await go(UTAH);
      expect(S.t).toBe(22);
      if (own) S.t = own;
      await settle();
      inZone('America/Denver');
      await settle();
      expect(S.t).toBe(shown);
    }
  });
  it('is on its day although that is over here', async () => {
    /* half past midnight in Vienna, and 16:30 of the day before in Utah */
    const night = Date.UTC(2026, 7, 13, 22, 30);
    await open();
    inZone('Europe/Vienna', night);
    await go(UTAH);
    inZone('America/Denver', night);
    tellMissed();
    await settle();
    expect([S.t, dayLabel(0).number, said]).toEqual([14, 13, []]);
  });
  it('that is over or not in the forecast yet opens today and says why', async () => {
    for (const [day, words] of [
      ['10', 'Mon 10 is over'],
      ['20', 'Thu 20 is not in the forecast yet']
    ]) {
      await open();
      S.t = Math.floor(nowT());
      await go(`${ELFER}&t=2026-08-${day}T12:00Z`);
      tellMissed();
      await settle();
      expect([S.t, said.map(message => message.words)]).toEqual([Math.floor(nowT()), [words]]);
    }
    await go(`${ELFER}&t=2026-08-10T12:00Z&sent=2026-08-09T18:00Z`);
    expect(textOf('.shared .pickup-note')).toBe('Mon 10 is over. Showing today');
  });
});

describe('the settings of a link', () => {
  /** A hang glider in still air, and a ground speed of 60 km/h. */
  const GLIDE = '?glide=47.09860,11.32430&glideMode=still&glidePolar=13,48,20,0.4,90';
  const ROUTE = `?route=${encodePoints([xy(47.0986, 11.3243), xy(47.12, 11.35), xy(47.15, 11.4)])}&routeSpeed=60&routeMode=ground`;
  it('keep the level of the speed layer with or without the wind overlay', async () => {
    for (const wind of [true, false]) {
      await open('?layer=speed&ref=msl&wheight=3000&wind=1');
      if (!wind) await go('over:wind');
      const height = (): string | null => find('.wind-height').getAttribute('aria-valuetext');
      expect(height()).toBe('3000 m MSL');
      const link = writeLink(S, clockNow());
      await open('?ref=agl&wheight=500');
      await go(link);
      expect([S.map.layer, S.map.wind, S.above, height()]).toEqual(['speed', wind, false, '3000 m MSL']);
    }
  });
  it('keep the altitude reference apart from the wind height', async () => {
    await open('?ref=agl&wind=1&wheight=surface');
    expect(S.above).toBe(true);
    await go('?ref=agl&wheight=500', '?ref=msl&wind=0');
    expect([S.above, S.map.height]).toEqual([false, { kind: 'surface' }]);
  });
  it('apply the default v1 glide polar without replacing a saved wing', async () => {
    await open('open:elfer', 'glide', 'dial:ratio,10', 'leave');
    expect(S.wing.ratio).toBe(13);
    await go('?glide=47.09860,11.32430&glideMode=still&t=2026-08-13T11:00Z&glideTo=47.14844,11.35848');
    expect(glideWing(S)).toEqual({ ratio: 8, speed: kmh(36), sink: 0, goalHeight: 0 });
    expect([S.glide.startHeight, nameOf('.head .sign'), S.wing.ratio]).toEqual([10, 'Goal out of reach', 13]);
  });
  it('are used by its glide only', async () => {
    const wing = () => ({ ...glideWing(S), still: S.glide.still });
    await open('open:elfer', 'glide');
    const own = wing();
    await open(GLIDE);
    expect(wing()).toEqual({
      ratio: 13,
      speed: expect.closeTo(kmh(48)) as number,
      sink: 0.4,
      still: true,
      goalHeight: 90
    });
    await go('dial:ratio,-2');
    expect([glideWing(S).ratio, S.wing.ratio]).toEqual([12, own.ratio]);
    await go('leave', 'open:elfer', 'glide');
    expect(wing()).toEqual(own);
  });
  it('are those of the pilot after a reload', async () => {
    await open('open:elfer', 'glide');
    await open(writeLink(S, clockNow()));
    await go('dial:ratio,2');
    expect([S.glide.wing, S.wing.ratio]).toEqual([null, 9]);
    await open('route', 'route-load:stubai');
    const { speed } = S.route;
    await open(writeLink(S, clockNow()));
    await go('route-speed:2', 'route-load:stubai');
    expect(S.route.speed).toBeCloseTo(speed + kmh(2));
  });
  it('are used by its route only', async () => {
    const speed = () => [S.route.speed, S.route.overGround];
    await open();
    const own = speed();
    await open(ROUTE);
    expect(speed()).toEqual([expect.closeTo(kmh(60)), true]);
    await go('route-load:stubai');
    expect(speed()).toEqual(own);
  });
  it('do not replace an open route that is not saved', async () => {
    await open('route', 'route-set:195900,128900;195940,128910;195960,128970');
    S.routes = [];
    const own = S.route.points;
    /* also if the same link is opened again */
    for (let i = 0; i < 2; i++) {
      await go(ROUTE);
      expect(S.route.points).not.toEqual(own);
      expect(S.routes.map(({ name, points }) => ({ name, points }))).toEqual([{ name: 'Unnamed route', points: own }]);
    }
  });
});

describe('a shared forecast', () => {
  const shared = (limits: string): string => `${ELFER}&limits=${limits}&sent=2026-08-12T18:00Z&t=2026-08-13T10:00Z`;
  const words = (): string | undefined => textOf('.shared-words');
  const limits = (): Limits => ({ wind: limitsNow().wind, gust: limitsNow().gust });
  it('has the limits of the sender, and every way out of it restores those of the reader', async () => {
    await open();
    S.hasLimits = true;
    const own = limits();
    for (const way of ['glide', 'route', 'open:kreuzjoch', 'shut']) {
      await go(shared('15,20'));
      expect([S.full, S.site?.id, words()]).toEqual(['shared', 'elfer', "Sender's limits: wind 15, gusts 20 km/h"]);
      /* chosen in another window */
      S.limits = LOOSE;
      expect(limits()).toEqual(STRICT);
      S.limits = own;
      await go(way);
      expect([S.full, limits()], way).toEqual([null, own]);
    }
  });
  it('keeps the gust warning in every display unit, including links without a unit', async () => {
    const link = `${ELFER}&sent=2026-08-13T08:00Z&t=2026-08-15T13:00Z&limits=19,25`;
    for (const wind of UNITS.wind) {
      await open(`unit:wind,${wind}`, link);
      expect(words()).toContain(wind);
      expect(nameOf('.shot svg')).toContain('Marginal, Gusts over limit');
      expect(find('.shot .mark').dataset['verdict']).toBe('care');
      await go('shared-open');
      expect(find('.head .mark').dataset['verdict']).toBe('care');
    }
  });
  it('compares in the sender’s unit until the reader returns to their own limits', async () => {
    for (const wind of UNITS.wind) {
      await open(`unit:wind,${wind}`, 'open:elfer');
      const sent = writeLink(S, clockNow(), { sent: Date.UTC(2026, 7, 13, 8) });
      const step = limitsNow().step;
      await open();
      S.hasLimits = true;
      const own = limitsNow().step;
      await go(sent);
      expect(limitsNow().step).toBe(step);
      await go('shared-open');
      expect(limitsNow().step).toBe(own);
    }
  });
  it('preserves the warning boundary for a limit of 10 mph', async () => {
    await open('unit:wind,mph', 'open:elfer');
    const mph = limitsNow().step!;
    S.limits = { ...S.limits, wind: 10 * mph };
    const call = () => verdictAtLaunch(14 * mph, null);
    expect(call()).toBe('care');
    await open(writeLink(S, clockNow(), { sent: Date.UTC(2026, 7, 13, 8) }));
    expect(call()).toBe('care');
  });
  it('names the limits of the reader if the link has none, or some that are not valid', async () => {
    for (const link of [shared('15,20').replace('&limits=15,20', ''), shared('15'), shared('15,20,300')]) {
      await open(link);
      expect(words(), link).toBe('Your limits: wind 25, gusts 32 km/h');
    }
  });
  it('opens on the page of the sender', async () => {
    await open(`${shared('28,20')}&view=sounding`, 'shared-open');
    expect([S.pane, S.page, S.full]).toEqual(['launch', 'sounding', null]);
  });
  it('leaves a reader without own limits with the stricter ones, also after a reload, until there are own ones', async () => {
    const reload = async (): Promise<void> => {
      const address = writeLink(S, clockNow());
      const { hasLimits, limits: kept } = S;
      await open();
      Object.assign(S, { hasLimits, limits: kept });
      await go(address);
    };
    await open(shared('28,20'), 'shared-open');
    expect(limits()).toEqual({ wind: kmh(25), gust: kmh(20) });
    await open(shared('15,20'), 'shared-open');
    await reload();
    expect([S.full, S.site?.id, limits()]).toEqual([null, 'elfer', STRICT]);
    await go('show:settings');
    find('[data-slide="limit:wind"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect([S.limits, S.hasLimits]).toEqual([{ ...STRICT, wind: kmh(16) }, true]);
    await go('default-limits', 'shut');
    await reload();
    expect([S.senderLimits, limits()]).toEqual([null, { wind: kmh(25), gust: kmh(32) }]);
  });
  it('is also a route or a glide', async () => {
    for (const [pane, acts] of [
      ['route', ['route', 'route-load:stubai']],
      ['glide', ['open:elfer', 'glide']]
    ] as const) {
      await open(...acts);
      S.limits = STRICT;
      const link = new URL(linkTo({ sent: Date.now() })).search;
      await open(link);
      expect([S.pane, S.full, limits()]).toEqual([pane, null, STRICT]);
    }
  });
});

describe('the driver', () => {
  const way = (): string | null => (has('.pickup a') ? find('.pickup a').getAttribute('href') : null);
  it('is sent to the goal of a glide if that is reached', async () => {
    await open('open:elfer', 'glide');
    const [x, y] = S.site!.at;
    await go(`tap:${x + 8},${y - 8}`, 'show:pickup');
    const { lat, lon } = latLon([x + 8, y - 8]);
    expect(way()).toBe(`https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(5)}%2C${lon.toFixed(5)}`);
    await go('shut', `tap:${x - 700},${y}`, 'show:pickup');
    expect(way()).toBeNull();
  });
  it('is not asked for a landing while the ground of a glide loads', async () => {
    const [x, y] = (await elfer()).at;
    use(changed({ relief: () => LOADING }));
    const isAsked = async (...acts: readonly string[]): Promise<boolean> => {
      await open('open:elfer', ...acts, 'show:pickup');
      return has('[data-act=choose-landing]');
    };
    expect([await isAsked(), await isAsked('glide', `tap:${x + 8},${y - 8}`)]).toEqual([true, false]);
  });
  it('is sent to a field that is chosen on the map from the page of a launch', async () => {
    await open('open:elfer', 'show:pickup');
    const [x, y] = S.site!.at;
    await tap('.pickup .button');
    expect([S.pane, S.full]).toEqual(['glide', null]);
    await go(`tap:${x - 700},${y}`);
    expect(S.full).toBeNull();
    await go(`tap:${x + 8},${y - 8}`);
    expect([S.full, way() !== null]).toEqual(['pickup', true]);
    await go('shut', `tap:${x + 9},${y - 9}`);
    expect([S.pane, S.full]).toEqual(['glide', null]);
  });
  it('sees the end of a route in the link', async () => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => void copied.push(text) } });
    await open('route', 'route-load:stubai', 'show:pickup');
    const own = textOf('.pickup');
    expect(own).toMatch(/^FulpmesThu 13, \d\d:\d0 \d\d:\d0–\d\d:\d0/);
    expect(find('.pickup-when').dataset['hold']).toBe('Landing, with forecast wind');
    await go('send-driver');
    await open(new URL(copied[0]!).search);
    expect([S.full, S.pane, textOf('.pickup')]).toEqual(['pickup', 'route', own]);
    use(withHours(() => null));
    await settle();
    expect(find('.pickup-when').dataset['hold']).toBe('Landing, without wind');
  });
});

it('sends a link without its words if they cannot be made', async () => {
  const share = vi.fn(async () => {});
  vi.stubGlobal('navigator', { share });
  const url = 'https://windmark.app/';
  await sendLink(url, () => Promise.reject(new Error('part not loaded')));
  expect(share).toHaveBeenCalledWith({ title: 'Windmark', text: 'Windmark', url });
});
describe('a shared picture', () => {
  it('says in words what it shows and what it was checked against', async () => {
    const one = await elfer();
    expect(launchShot(one, S.t).text).toMatch(
      /^Elfer, Thu 13, 13:00: In limits\. In limits [\d–, ]+\. Limits: wind 25, gusts 32 km\/h\.$/
    );
    use(eachHour(hour => ({ ...hour, ...STORM })));
    await open('open:elfer', 'glide', 'tap:195912,129480');
    expect(glideShot()!.text).toMatch(/^Elfer, Thu 13, 13:00: No-go, Thunderstorm\. [\d.]+ km, arrival/);
    await open('route', 'route-load:stubai');
    expect(routeShot()!.text).toMatch(
      /^Stubai and back, Thu 13, 13:00–\d\d:\d\d, 24\.6 km: No-go, Thunderstorm\. Average speed 20 km\/h\. Limits: wind/
    );
  });
  it('has units and no handles, and no height without a wind', async () => {
    await open('open:elfer', 'glide', 'tap:195912,129480');
    expect(glideShot()!.svg).not.toContain('role="slider"');
    expect(launchShot(S.site!, S.t).svg).toMatch(/>[\d,]+ m</);
    use(withHours(() => null));
    await settle();
    expect(glideShot()!.text).toMatch(/13:00: No forecast\. [\d.]+ km\. Glide ratio/);
  });
  it('reports a toast cleanly when sending an image fails', async () => {
    await open('open:elfer', 'show:share');
    const spy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      throw new Error('raster failed');
    });
    try {
      await go('send-picture');
      expect(said).toContainEqual(expect.objectContaining({ icon: 'camera', words: 'Image could not be saved' }));
    } finally {
      spy.mockRestore();
    }
  });
});
