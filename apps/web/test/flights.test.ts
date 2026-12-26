// @vitest-environment happy-dom
/** Routes and airspace sections have the same weather as the page of a launch. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blank, mapReading, valueOf, type Airspace, type Feed } from '@av/feed';
import { distance, isDark, kmh, latLon, pointName, WAITING, type Pos } from '@av/pilot';
import type { Hour } from '@av/sky';
import { blow } from '../../../packages/pilot/test/noon.ts';
import { sea, square, zoneOn } from '../../../packages/pilot/test/zones.ts';
import { clockNow, msOf } from '../src/core/clock.ts';
import { connect, feed as currentFeed } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { dayHours, lastHour } from '../src/core/time.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { flight, reliefOf, routeNow, verdictAlong } from '../src/route/flight.ts';
import { routeProfile } from '../src/route/profile.ts';
import { waveThrough, windAt } from '../src/route/wave/cut.ts';
import { wavePicture } from '../src/route/wave/picture.ts';
import { barNow, bars, calm, calmWeek, isGreen, LIFT, STORM, type Weather } from './flying.ts';
import { changed, NOON, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => connect(feed));
const weather = (change: Weather): void => connect(calmWeek(feed, change));
/** The verdict in the head of the pane, in words. */
const said = (): string => root.querySelector('.head [aria-label]')!.getAttribute('aria-label')!;

describe('a route', () => {
  /** A triangle from a launch, or from a place beside it. */
  const fly = async (aside = 0) => {
    await phone.walk(['open:elfer']);
    const [x, y] = S.site!.at;
    await phone.go('route');
    const points: Pos[] = [
      [x + aside, y],
      [x + 40, y + 60],
      [x + 5, y + 70]
    ];
    S.route = { ...S.route, points };
    await phone.settle();
    return routeNow()!;
  };
  it('starts at a launch that has to be in limits', async () => {
    weather({});
    expect([(await fly()).verdict, said()]).toEqual(['ok', expect.stringMatching(/^Route, .*, In limits$/)]);
    weather({ from: 225, speed: 20 });
    const { verdict, reason, worst } = await fly();
    expect([verdict, reason, distance(worst!.middle, S.route.points[0]!)]).toEqual(['no', 'behind', 0]);
    expect(barNow()).toMatchObject({ verdict: 'no', name: 'Tailwind' });
  });
  it('is judged again when the limits change', async () => {
    weather({ speed: 20 });
    expect((await fly()).verdict).toBe('ok');
    const { limits } = S;
    S.limits = { ...limits, wind: kmh(10) };
    await phone.settle();
    expect(routeNow()!.verdict).toBe('no');
    S.limits = limits;
  });
  it('is dashed on the map where a check was not possible', async () => {
    const dashes = async (change: Weather): Promise<boolean> => {
      weather(change);
      await fly();
      const setLineDash = vi.fn();
      const stage = mapStage()!;
      Object.assign(stage.sheet('lines'), { setLineDash });
      stage.draw();
      return setLineDash.mock.calls.some(([dash]) => (dash as readonly number[]).length > 0);
    };
    expect([await dashes({}), await dashes({ risks: null })]).toEqual([false, true]);
  });
  it('in the list has the weather of every place on its way at the hour it is reached', async () => {
    const markWith = async (isStormy: (at: Pos, t: number) => boolean): Promise<string | undefined> => {
      connect(withHours(feed, (hour, { at, t }) => hour && calm(hour, isStormy(at, t) ? STORM : {})));
      await phone.walk(['route', 'route-page:saved']);
      return root.querySelector<HTMLElement>('.route-row .mark')?.dataset['verdict'];
    };
    await phone.walk([]);
    const [start] = S.routes[0]!.points;
    const isFarther = (at: Pos): boolean => distance(at, start!) > 5000;
    expect([
      await markWith(() => false),
      await markWith(isFarther),
      await markWith((at, t) => isFarther(at) && t === NOON),
      await markWith((_, t) => t > NOON)
    ]).toEqual(['ok', 'no', 'no', 'no']);
  });
  it('starts at the launch that its first point is meant for, or else from the slope there', async () => {
    weather({ from: 225, speed: 12 });
    /* 70 m beside the launch, and 200 m */
    expect([(await fly(1)).reason, (await fly(3)).worst!.metres]).toEqual(['behind', 0]);
    weather({});
    connect(changed(currentFeed(), { launches: () => blank('failed') }));
    await phone.settle();
    expect(routeNow()).toMatchObject({ verdict: 'ok', reason: 'start-unchecked', soft: true });
  });
  it('is incomplete while its start is dragged', async () => {
    weather({ from: 225, speed: 12 });
    expect((await fly()).reason).toBe('behind');
    const { points } = S.route;
    const [start, ...rest] = points;
    const moved: Pos = [start![0] + 9, start![1]];
    Object.assign(S.route, { isDragged: true, history: [{ points, name: '' }], points: [moved, ...rest] });
    await phone.settle();
    expect(routeNow()!.stretches.length).toBeGreaterThan(3);
    expect(routeNow()).toMatchObject({ reason: 'start-unchecked', soft: true });
    S.route.isDragged = false;
  });
  it('has no result while the weather on its way is loading', async () => {
    weather({});
    expect(await fly()).not.toBeNull();
    connect(
      changed(currentFeed(), {
        along: (...how) =>
          mapReading(feed.along(...how), ({ at }) => ({
            at: (place, ms) => (clockNow().t(ms) > NOON ? undefined : at(place, ms))
          }))
      })
    );
    expect([routeNow(), verdictAlong(S.route.points)]).toEqual([null, WAITING]);
  });
  it('is a no with gusts far over the limit', async () => {
    weather({ gust: kmh(60) });
    for (const aside of [0, 3]) expect((await fly(aside)).reason).toBe('gust-far');
    expect(bars().some(isGreen)).toBe(false);
  });
  it('shows the forecast at a turnpoint for the time of arrival, and then has its own start again', async () => {
    weather({});
    await phone.walk(['route', 'route-load:rofan']);
    S.t = 11.25;
    await phone.settle();
    const arrival = routeNow()!.times[2]!;
    expect(arrival).toBeGreaterThan(12);
    await phone.go('route-pick:2', 'route-here');
    expect([S.pane, S.t]).toEqual(['launch', Math.round(arrival)]);
    await phone.go('back');
    expect([S.pane, S.t]).toEqual(['route', 11.25]);
    /* after the last hour of the time bar */
    S.t = lastHour();
    await phone.settle();
    expect(routeNow()!.times[2]).toBeGreaterThan(lastHour() + 0.5);
    await phone.go('route-pick:2', 'route-here');
    expect(S.t).toBe(lastHour());
  });
  it('has the verdict of its minute on the time bar', async () => {
    /* rain from 11:00 to 12:00, the value of 12:00 */
    connect(withHours(feed, (hour, { t }) => hour && calm(hour, { rain: t % 24 > 11 && t % 24 <= 12 ? 3 : 0 })));
    await fly();
    const both = async (t: number) => {
      S.t = t;
      await phone.settle();
      const slider = root.querySelector('.hours')!.getAttribute('aria-valuetext')!;
      return [routeNow()!.verdict, / (In limits|No-go, Rain)$/.exec(slider)?.[1]];
    };
    expect([await both(12), await both(12.25)]).toEqual([
      ['no', 'No-go, Rain'],
      ['ok', 'In limits']
    ]);
  });
  it('keeps the sign of its verdict clear of the names of airspace', async () => {
    weather({});
    await phone.walk(['route', 'route-load:stubai']);
    const { points } = S.route;
    const relief = valueOf(reliefOf(points))!;
    const flown = routeNow()!;
    /* the name of a zone over the whole route is in the middle */
    const over = { ...zoneOn(square(points[1]!, 900), { floor: sea(3000), ceiling: sea(6000) }), id: 'over', cls: 'D' };
    const signAt = (share: number): number => {
      const stretch = flown.stretches[Math.floor(flown.stretches.length * share)]!;
      const worst = { ...stretch, verdict: 'no' } as const;
      const svg = routeProfile({ ...flown, worst }, { points, relief, zones: [over as unknown as Airspace] }, 360);
      expect(svg).toMatch(/airspace-name.*class="mark"/);
      return Number(/.*class="mark"[^>]* y="([\d.-]+)"/.exec(svg)![1]);
    };
    expect(signAt(0.5) - signAt(0.1)).toBeGreaterThan(8);
  });
  it('has a cut through the wave with its ends, its length, its start and the true winds', async () => {
    await phone.walk(['route', 'route-load:stubai']);
    S.t = 24 + 15;
    const wave = valueOf(waveThrough(S.route.points[0]!))!;
    const svg = wavePicture(wave, 360);
    const texts = [...svg.matchAll(/<text class="number"[^>]*>([^<]+)</g)].map(([, text]) => text);
    expect(texts).toEqual([pointName(wave.from), '26 km', pointName(wave.from + 180)]);
    expect(/class="launch-dot" cx="(\d+)/.exec(svg)?.[1]).toBe('198');
    const turned = [...svg.matchAll(/rotate\(([\d.-]+)\)[^>]*><path class="wind-arrow/g)].map(([, turn]) =>
      Number(turn)
    );
    expect(turned).toEqual([3000, 4000, 5000, 6000].map(z => expect.closeTo(windAt(wave.at, z)!.from + 180, 0)));
  });
  it('has a group whose middle wing flies at its own speed', async () => {
    weather({});
    await phone.walk(['route', 'route-load:rofan', 'route-page:group']);
    const speeds = [...root.querySelectorAll('.over .value')].map(({ textContent }) => textContent);
    expect(speeds).toEqual(['18', '24', '30']);
    const landings = [...root.querySelectorAll('.over .number')].map(({ textContent }) => textContent);
    expect(root.querySelector('.head small')?.textContent).toBe(`13:00–${landings[1]}`);
  });
  it('has the wind of its verdict at the landing on the page of the group', async () => {
    const warnings = async (speed: number): Promise<number> => {
      weather({});
      const quiet = currentFeed();
      const windy = (hour: Hour): Hour => ({
        ...hour,
        levels: hour.levels.map(level => ({ ...level, ...blow(45, speed) }))
      });
      connect(
        changed(quiet, {
          along: (...how) =>
            mapReading(quiet.along(...how), ({ at }) => ({
              at(place, ms) {
                const hour = at(place, ms);
                return hour && windy(hour);
              }
            }))
        })
      );
      await fly();
      await phone.go('route-page:group');
      return root.querySelectorAll('.chart .warning').length;
    };
    /* the wind at 10 m stays at 3 km/h */
    expect([await warnings(3), await warnings(30)]).toEqual([0, dayHours().length]);
  });
  it('has the weather and the light of the minute it is flown', async () => {
    /* rain from 13:00 to 14:00, the value of 14:00 */
    const rainAt = (t: number): number => (t % 24 > 13 && t % 24 <= 14 ? 3 : 0);
    connect(withHours(feed, (hour, { t }) => hour && calm(hour, { rain: rainAt(t) })));
    const { stretches } = await fly();
    expect(stretches.map(({ reason }) => reason === 'rain')).toEqual(stretches.map(({ t }) => rainAt(t) > 0));
    const starts = [12.25, 13, 13.5, 14.25].map(start => flight(S.route.points, start)!.reason);
    expect(starts).toEqual([null, 'rain', 'rain', null]);
    /* it takes an hour, and ends after the twilight */
    const late = flight(S.route.points, 20, kmh(6))!.stretches;
    const isLate = late.map(({ reason }) => reason === 'dark');
    expect(isLate).toEqual(late.map(({ middle, t }) => isDark(latLon(middle), msOf(t))));
    expect(new Set(isLate).size).toBe(2);
  });
  it('has the weather between its profiles again when its day is opened again', async () => {
    /* like the forecast, this one has it only for the open day */
    const along: Feed['along'] = (points, choice, first) =>
      mapReading(feed.along(points, choice, first), ({ at }) => ({
        at(place, ms) {
          const hour = at(place, ms);
          const isLoaded = Math.abs(ms - first) < 12 * 3_600_000;
          return hour && calm(hour, isLoaded ? { rain: 6 } : { rough: true });
        }
      }));
    weather({});
    connect(changed(currentFeed(), { along }));
    const callOn = async (day: number): Promise<string> => {
      S.t = day * 24 + NOON;
      await phone.settle();
      const { verdict, soft, reason } = routeNow()!;
      return [verdict, soft, reason, barNow().verdict].join();
    };
    await fly();
    expect([await callOn(2), await callOn(1), await callOn(2)]).toEqual(Array(3).fill('no,false,rain,no'));
  });
});

describe('an airspace section', () => {
  it('has the wind above the ground of its place', async () => {
    const [x, y] = [196_100, 129_300];
    const windy = async (from: number): Promise<string> => {
      connect(
        withHours(feed, hour => {
          const quiet = hour && calm(hour);
          const levels = quiet?.levels.map(level => ({ ...level, ...(level.z > from ? blow(45, 60) : {}) }));
          return quiet && { ...quiet, levels: levels! };
        })
      );
      await phone.walk([`here:${x},${y}`]);
      await phone.go('zone:');
      return said();
    };
    const ground = valueOf(feed.relief([x - 50, y - 50, x + 50, y + 50], 100))!.at(x, y)!;
    expect(await windy(ground + 200)).toMatch(/^No-go, (Strong wind|Wind)/);
    expect(await windy(ground + 3000)).not.toMatch(/^No-go/);
  });
  it('is a no at night and in a storm', async () => {
    const page = async (t: number) => {
      await phone.walk(['open:elfer']);
      const [zone] = valueOf(feed.airspace([S.map.x - 400, S.map.y - 400, S.map.x + 400, S.map.y + 400]))!;
      await phone.go(`zone:${zone!.id}`);
      S.t = t;
      await phone.settle();
      return said();
    };
    weather({ lift: { ...LIFT, top: null, climb: 0 } });
    expect(await page(NOON)).toMatch(/^In limits|Airspace$/);
    expect(await page(22)).toBe('No-go, Night');
    weather(STORM);
    expect(await page(NOON)).toBe('No-go, Thunderstorm');
    expect(bars().some(isGreen)).toBe(false);
  });
});
