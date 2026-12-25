// @vitest-environment happy-dom
/** Glides, routes and airspace sections have the same weather as the page of a launch. */
import { afterEach, describe, expect, it } from 'vitest';
import { mapReading, valueOf, type Airspace, type Feed } from '@av/feed';
import { distance, isDark, kmh, latLon, lengthOf, xy, type LatLon, type Pos } from '@av/pilot';
import type { Hour } from '@av/sky';
import { blow } from '../../../packages/pilot/test/noon.ts';
import { sea, square, zoneOn } from '../../../packages/pilot/test/zones.ts';
import type { Bar } from '../src/core/bar.ts';
import { dayBars } from '../src/core/bars.ts';
import { clockNow, msOf } from '../src/core/clock.ts';
import { connect, feed as currentFeed } from '../src/core/feed.ts';
import { readLink, writeLink } from '../src/core/link/index.ts';
import { S } from '../src/core/state.ts';
import { dayOf, hourOf, HOURS } from '../src/core/time.ts';
import { glideNow, lowPlace } from '../src/glide/model.ts';
import { follow } from '../src/places/follow.ts';
import { flight, reliefOf, routeNow } from '../src/route/flight.ts';
import { routeProfile } from '../src/route/profile.ts';
import { flownWay, heightOn } from '../src/route/way.ts';
import { changed, DRY, NOON, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => connect(feed));

const LIFT = { top: 3600, climb: 2, base: null, cloudTop: null, clouds: 'none' } as const;
type Weather = Partial<Hour> & { from?: number; speed?: number };
/** A dry and calm hour, with the changes of a test. Elfer faces north-east. */
function calm(hour: Hour, { from = 45, speed = 3, ...change }: Weather = {}): Hour {
  const wind = blow(from, speed);
  const levels = hour.levels.map(level => ({ ...level, ...wind, dew: (level.temp ?? 0) - 15 }));
  return { ...hour, ...DRY, ...wind, gust: kmh(12), lift: LIFT, levels, ...change };
}
/** The same hour all week. */
const weather = (change: Weather): void => connect(withHours(feed, hour => hour && calm(hour, change)));
const STORM = { storm: 3, rain: 8 } as const;

const bars = (): readonly Bar[] => valueOf(dayBars('main', dayOf(S.t)))!;
const barNow = (): Bar => bars()[HOURS.indexOf(hourOf(S.t))]!;
const isGreen = ({ verdict }: Bar): boolean => verdict === 'ok';
/** The verdict in the head of the pane, in words. */
const said = (): string => root.querySelector('.head [aria-label]')!.getAttribute('aria-label')!;

describe('a glide', () => {
  /** A glide to the landing of the launch. */
  const open = async (): Promise<Pos> => {
    await phone.walk(['open:elfer', 'glide']);
    return S.site!.at;
  };
  const from = async ([x, y]: Pos, startHeight: number): Promise<void> => {
    Object.assign(S.glide, { from: { kind: 'spot', at: [x, y] }, startHeight });
    await phone.settle();
  };
  it('is a no in a storm, from a launch, from a slope beside it, and from the air', async () => {
    weather({});
    const launch = await open();
    expect([said(), bars().some(isGreen)]).toEqual(['In limits', true]);
    weather(STORM);
    const words = [];
    for (const [aside, startHeight] of [
      [0, 10],
      [0.5, 10],
      [30, 700]
    ] as const) {
      await from([launch[0] + aside, launch[1]], startHeight);
      words.push(said(), bars().some(isGreen));
    }
    expect(words).toEqual(Array(3).fill(['No, Thunderstorm', false]).flat());
  });
  it('depends on the wind at the slope it starts from, but not from high above', async () => {
    weather({ from: 225, speed: 20 });
    const launch = await open();
    expect(said()).toBe('No, Tailwind');
    await from([launch[0] + 0.5, launch[1] + 0.5], 10);
    expect(said()).toMatch(/^(No|Care), (Tailwind|Crosswind)/);
    await from(launch, 700);
    expect(said()).toBe('No, Tailwind');
    await from([launch[0] + 0.5, launch[1] + 0.5], 700);
    expect(said()).toBe('In limits');
  });
  it('depends on the wind at its goal', async () => {
    weather({});
    await open();
    /* a field 400 m beside the landing of the launch */
    const [x, y] = valueOf(feed.landing(S.site!))!.at;
    const goal: Pos = [x + 4, y + 4];
    const isGoal = (place: LatLon): boolean => distance(xy(place.lat, place.lon), goal) < 100;
    const dry = currentFeed();
    const windy = (hour: Hour): Hour => ({
      ...hour,
      levels: hour.levels.map(level => ({ ...level, ...blow(45, 60) }))
    });
    S.glide.goal = goal;
    await phone.settle();
    const before = said();
    connect(
      changed(dry, {
        week: (place, ...how) =>
          mapReading(dry.week(place, ...how), week => ({
            ...week,
            at: ms => (isGoal(place) ? windy(week.at(ms)!) : week.at(ms))
          }))
      })
    );
    await phone.settle();
    expect([before, said()]).toEqual(['In limits', 'No, Landing too windy']);
    expect(bars().some(isGreen)).toBe(false);
  });
  it('has the same result after its link is opened', async () => {
    for (const change of [{}, STORM, { from: 225, speed: 20 }, { gust: kmh(36) }]) {
      weather(change);
      await open();
      const own = [said(), Math.round(glideNow()!.line!.arrivalHeight)];
      const link = writeLink(S, clockNow(), { sent: Date.now() });
      await phone.walk([]);
      follow(readLink(link));
      await phone.settle();
      expect([said(), Math.round(glideNow()!.line!.arrivalHeight)], link).toEqual(own);
    }
  });
  it('from a turnpoint starts at the height of the route there, also in its link', async () => {
    weather({});
    await phone.walk(['route', 'route-load:stubai', 'route-pick:1']);
    const height = heightOn(flownWay(routeNow()!), lengthOf(S.route.points.slice(0, 2)));
    await phone.walk(['route', 'route-load:stubai', 'route-pick:1', 'route-glide']);
    const { alt } = glideNow()!.start;
    /* the route has terrain of a lower resolution */
    expect(Math.abs(alt - height)).toBeLessThan(60);
    const link = writeLink(S, clockNow());
    await phone.walk([]);
    follow(readLink(link));
    await phone.settle();
    expect(glideNow()!.start.alt).toBeCloseTo(alt, 0);
  });
  it('has the same result on the time bar and in the pane', async () => {
    weather({});
    await phone.walk(['open:elfer', 'glide']);
    /* in still air the search finds no path: it leads less than 50 m over a ridge */
    const over = {
      from: { kind: 'spot', at: [196284, 129589] },
      goal: [196329, 129659],
      startHeight: 400,
      goalHeight: 50
    };
    const both = async (still: boolean) => {
      Object.assign(S.glide, over, { still });
      await phone.settle();
      return [glideNow()!.verdict, barNow().verdict];
    };
    expect([await both(true), await both(false)]).toEqual([
      ['no', 'no'],
      ['ok', 'ok']
    ]);
  });
});

describe('the lowest place of a glide', () => {
  type Flown = Parameters<typeof lowPlace>[0];
  const marked = (height: number, more: Partial<Flown> = {}) => {
    const lowest = { height, metres: 900, at: [0, 0] as const };
    return lowPlace({ ok: true, arrivalHeight: 600, lowest, ...more } as Flown)?.verdict;
  };
  it('has a mark if it is less than 250 m above the ground and lower than the goal', async () => {
    await phone.walk([]);
    S.glide.goalHeight = 100;
    expect([marked(260), marked(240), marked(90)]).toEqual([undefined, null, 'care']);
    expect(marked(240, { arrivalHeight: 200 })).toBeUndefined();
    expect(marked(40, { ok: false })).toBe('no');
    /* the glide is too short, so this place is not the reason */
    expect(marked(20, { ok: false, arrivalHeight: 60 })).toBe('care');
  });
});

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
    expect((await fly(3)).reason).not.toBe('behind');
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
    expect([await warnings(3), await warnings(30)]).toEqual([0, HOURS.length]);
  });
  it('has the weather and the light of the minute it is flown', async () => {
    /* rain from 13:00 to 14:00, the value of 14:00 */
    const rainAt = (t: number): number => (t % 24 > 13 && t % 24 <= 14 ? 3 : 0);
    connect(withHours(feed, (hour, t) => hour && calm(hour, { rain: rainAt(t) })));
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
    expect(await page(22)).toBe('No, Dark');
    weather(STORM);
    expect(await page(NOON)).toBe('No, Thunderstorm');
    expect(bars().some(isGreen)).toBe(false);
  });
});
