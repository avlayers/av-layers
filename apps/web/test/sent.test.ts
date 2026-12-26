// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unserved } from '@av/feed';
import { DEFAULT_LIMITS, kmh, latLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import { LOOSE, STRICT } from '../../../packages/pilot/test/limits.ts';
import { clockNow } from '../src/core/clock.ts';
import { connect } from '../src/core/feed.ts';
import { limitsNow } from '../src/core/limits.ts';
import { readLink, writeLink } from '../src/core/link/index.ts';
import { S } from '../src/core/state.ts';
import { follow } from '../src/places/follow.ts';
import { linkTo } from '../src/share/send.ts';
import { glideShot } from '../src/share/shot/glide.ts';
import { shotNow } from '../src/share/shot/index.ts';
import { launchShot } from '../src/share/shot/launch.ts';
import { routeShot } from '../src/share/shot/route.ts';
import { faults } from './faults.ts';
import { changed, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
afterEach(() => connect(phone.feed));
const SENT = '?site=47.09860,11.32430&limits=15,20,15,1.2,300&sent=2026-08-12T18:00Z&t=2026-08-13T10:00Z';
const words = (): string | null | undefined => phone.root.querySelector('.shared-words')?.textContent;

it('shows a shared forecast with the limits of the sender, then the map with those of the reader', async () => {
  await phone.walk([]);
  const own = limitsNow();
  follow(readLink(SENT));
  await phone.settle();
  expect([S.full, S.site?.id]).toEqual(['shared', 'elfer']);
  expect(words()).toBe("Sender's limits: wind 15, gusts 20, landing 15 km/h, climb 1.2 m/s, cloud base +300 m");
  expect(faults(phone.root)).toEqual([]);
  await phone.go('show:guide', 'shut');
  expect(S.full).toBe('shared');
  await phone.go('shut');
  expect([S.full, limitsNow(), S.sent]).toEqual([null, own, null]);
});
it('names the limits of the reader if the link has none, or some that are not valid', async () => {
  for (const limits of ['', '&limits=15,20,15,1.2', '&limits=15,20,15,1.2,300,7']) {
    await phone.walk([]);
    follow(readLink(SENT.replace(/&limits=[^&]*/, limits)));
    await phone.settle();
    expect(words(), limits).toBe('Your limits: wind 25, gusts 32, landing 25 km/h, climb 3.0 m/s, cloud base +150 m');
  }
});
describe('a reader with the default limits', () => {
  const opened = async (limits: string): Promise<void> => {
    await phone.walk([]);
    S.hasLimits = false;
    follow(readLink(SENT.replace('15,20,15,1.2,300', limits)));
    await phone.settle();
    await phone.go('shared-open');
  };
  it('keeps those of the sender that are stricter', async () => {
    await opened('15,20,15,1.2,300');
    expect(limitsNow()).toMatchObject(STRICT);
    await opened('28,20,30,5,100');
    expect(limitsNow()).toMatchObject({ ...DEFAULT_LIMITS, gust: kmh(20) });
  });
  it.each([
    ['route', ['route', 'route-load:stubai']],
    ['glide', ['open:elfer', 'glide']]
  ])('keeps them also for a %s', async (pane, acts) => {
    await phone.walk(acts);
    S.limits = STRICT;
    const link = new URL(linkTo({ sent: Date.now() })).search;
    await phone.walk([]);
    S.hasLimits = false;
    follow(readLink(link));
    await phone.settle();
    expect([S.pane, S.full]).toEqual([pane, null]);
    expect(limitsNow()).toMatchObject(STRICT);
  });
  it('keeps them over a reload, until there are own ones', async () => {
    await opened('15,20,15,1.2,300');
    const reload = async (): Promise<void> => {
      const address = writeLink(S, clockNow());
      const { hasLimits, limits } = S;
      await phone.walk([]);
      Object.assign(S, { hasLimits, limits });
      follow(readLink(address));
      await phone.settle();
    };
    await reload();
    expect([S.full, S.site?.id]).toEqual([null, 'elfer']);
    expect(limitsNow()).toMatchObject(STRICT);
    await phone.go('show:settings', 'default-limits', 'shut');
    await reload();
    expect([S.senderLimits, limitsNow()]).toEqual([null, expect.objectContaining(DEFAULT_LIMITS)]);
  });
  it('changes one of the limits in use', async () => {
    await opened('15,20,15,1.2,300');
    await phone.go('show:settings');
    const slider = phone.root.querySelector('[data-slide="limit:wind"]')!;
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect([S.limits, S.hasLimits]).toEqual([{ ...STRICT, wind: kmh(16) }, true]);
  });
});

it('keeps an open route that is not saved when a link brings another one', async () => {
  await phone.walk(['route', 'route-load:stubai']);
  const theirs = new URL(linkTo({ sent: Date.now() })).search;
  await phone.walk([]);
  S.routes = [];
  const [x, y] = [S.map.x, S.map.y];
  await phone.go(`route-set:${x},${y};${x + 40},${y + 10};${x + 60},${y + 70}`);
  const own = S.route.points;
  expect(own.length).toBe(3);
  /* the same link again, for example after a reload */
  for (let i = 0; i < 2; i++) {
    follow(readLink(theirs));
    await phone.settle();
    expect(S.route.points).not.toEqual(own);
    expect(S.routes.map(({ name, points }) => ({ name, points }))).toEqual([{ name: 'Unnamed route', points: own }]);
  }
});
it('sends the driver to the goal of the glide', async () => {
  connect(changed(phone.feed, { landing: () => unserved('landings'), landings: () => unserved('landings') }));
  const drive = (): string | null | undefined => phone.root.querySelector('.pickup a')?.getAttribute('href');
  await phone.walk(['open:elfer', 'show:pickup']);
  expect(drive()).toBeUndefined();
  await phone.go('glide');
  expect([S.full, S.pane]).toEqual([null, 'glide']);
  const [x, y] = S.site!.at;
  await phone.go(`glide-to:${x + 8},${y - 8}`, 'show:pickup');
  const { lat, lon } = latLon([x + 8, y - 8]);
  expect(drive()).toBe(`https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(5)}%2C${lon.toFixed(5)}`);
});
it('sends no driver to a goal that the glide does not reach', async () => {
  connect(changed(phone.feed, { landing: () => unserved('landings'), landings: () => unserved('landings') }));
  await phone.walk(['open:elfer', 'glide']);
  const [x, y] = S.site!.at;
  const drive = async (dx: number, dy: number): Promise<boolean> => {
    await phone.go(`glide-to:${x + dx},${y + dy}`, 'show:pickup');
    const hasWay = phone.root.querySelector('.pickup a') !== null;
    await phone.go('shut');
    return hasWay;
  };
  expect([await drive(8, -8), await drive(-700, 0)]).toEqual([true, false]);
});
it('sends a route to the driver, who sees the end of it', async () => {
  const copied: string[] = [];
  vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => void copied.push(text) } });
  await phone.walk(['route', 'route-load:stubai']);
  phone.root.querySelector<HTMLElement>('.head [data-act="show:share"]')!.click();
  await phone.settle();
  await phone.go('show:pickup');
  const page = (): string | undefined => phone.root.querySelector('.pickup')?.textContent;
  const own = page();
  expect(own).toMatch(/^FulpmesThu 13, \d\d:\d0 .*Landing, with forecast wind$/);
  await phone.go('send-driver');
  const [link] = copied;
  await phone.walk([]);
  follow(readLink(new URL(link!).search));
  await phone.settle();
  expect([S.full, S.pane, page()]).toEqual(['pickup', 'route', own]);
  await phone.go('shut');
  expect([S.full, S.pane]).toEqual([null, 'route']);
  vi.unstubAllGlobals();
});
it.each([
  { pane: 'glide', acts: ['open:elfer', 'glide'] },
  { pane: 'route', acts: ['route', 'route-load:stubai'] }
])('says that the time of a $pane leaves out a wind that is not known', async ({ acts }) => {
  connect(withHours(phone.feed, () => null));
  await phone.walk([...acts, 'show:pickup']);
  expect(phone.root.querySelector('.pickup .quiet')?.textContent).toBe('Landing, without wind');
});
describe('a shared picture', () => {
  const glide = async (hour: Parameters<typeof withHours>[1]) => {
    connect(withHours(phone.feed, hour));
    await phone.walk(['open:elfer', 'glide']);
    return glideShot()!;
  };
  it('says in words what it shows and what it was checked against', async () => {
    await phone.walk(['open:elfer']);
    expect(launchShot(S.site!, S.t).text).toBe(
      'Elfer, Thu 13, 13:00: In limits. In limits 10–14, 18–19. Limits: wind 25, gusts 32, landing 25 km/h, climb 3.0 m/s, cloud base +150 m.'
    );
    const stormy = (hour: Hour | null | undefined) => hour && { ...hour, storm: 3 as const, rain: 8 };
    expect((await glide(stormy)).text).toMatch(
      /^Elfer to Neustift, Thu 13, 13:00: No-go, Thunderstorm\. [\d.]+ km, arrival/
    );
    await phone.walk(['route', 'route-load:stubai']);
    expect(routeShot()!.text).toMatch(
      /^Stubai and back, \d+ km, Thu 13, 13:00–\d\d:\d\d: No-go, Thunderstorm\. Mean airspeed 24 km\/h\. Limits: wind/
    );
    S.route.name = '';
    expect(routeShot()!.text).toMatch(/^\p{Lu}\p{L}+ to Fulpmes, \d+ km, /u);
  });
  it('is that of the glide, also without a goal', async () => {
    connect(changed(phone.feed, { landing: () => unserved('landings'), landings: () => unserved('landings') }));
    await phone.walk(['open:elfer', 'glide']);
    expect((await shotNow())!.text).toMatch(/^Elfer, Thu 13, 13:00: .*Reach \d+/);
  });
  it('has units and no handles', async () => {
    await phone.walk(['open:elfer', 'glide']);
    const { svg } = glideShot()!;
    expect(svg).not.toContain('role="slider"');
    expect(launchShot(S.site!, S.t).svg).toMatch(/>[\d,]+ m</);
  });
  it('has no arrival height without a wind', async () => {
    expect((await glide(() => null)).text).toMatch(
      /^Elfer to Neustift, Thu 13, 13:00: No forecast\. [\d.]+ km\. Glide ratio/
    );
  });
});
it('restores the limits of the reader', async () => {
  await phone.walk([]);
  const own = limitsNow();
  for (const way of ['glide', 'route', 'open:kreuzjoch', 'frame', 'shut:all']) {
    follow(readLink(SENT));
    await phone.settle();
    expect(limitsNow()).not.toEqual(own);
    /* chosen in another window */
    S.limits = LOOSE;
    expect(limitsNow()).toMatchObject(STRICT);
    S.limits = DEFAULT_LIMITS;
    await phone.go(way);
    expect([way, S.full, limitsNow()]).toEqual([way, null, own]);
  }
});
