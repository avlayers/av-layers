// @vitest-environment happy-dom
/** Glides have the same weather as the page of a launch. */
import { afterEach, describe, expect, it } from 'vitest';
import { mapReading, ready, unserved, valueOf, type Airspace, type Feed } from '@av/feed';
import { bareSpot, distance, kmh, lengthOf, type Pos } from '@av/pilot';
import { blow } from '../../../packages/pilot/test/noon.ts';
import { sea, square, zoneOn } from '../../../packages/pilot/test/zones.ts';
import { assess } from '../src/core/assessment.ts';
import { clockNow } from '../src/core/clock.ts';
import { connect, feed as currentFeed } from '../src/core/feed.ts';
import { readLink, writeLink } from '../src/core/link/index.ts';
import { S } from '../src/core/state.ts';
import { dayHours } from '../src/core/time.ts';
import { glideNow, lowPlace } from '../src/glide/model.ts';
import { glideGoal } from '../src/glide/search.ts';
import { glideStart } from '../src/glide/start.ts';
import { arrivalText } from '../src/glide/texts.ts';
import { follow } from '../src/places/follow.ts';
import { routeNow } from '../src/route/flight.ts';
import { heightOn } from '../src/route/way.ts';
import { glideShot } from '../src/share/shot/glide.ts';
import { barNow, bars, calm, calmWeek, isGreen, LIFT, STORM, type Weather } from './flying.ts';
import { changed, NOON, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => connect(feed));
const weather = (change: Weather): void => connect(calmWeek(feed, change));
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
    expect(words).toEqual(Array(3).fill(['No-go, Thunderstorm', false]).flat());
  });
  it('depends on the wind at the slope it starts from, but not from high above', async () => {
    weather({ from: 225, speed: 20 });
    const launch = await open();
    expect(said()).toBe('No-go, Tailwind');
    await from([launch[0] + 0.5, launch[1] + 0.5], 10);
    expect(said()).toMatch(/^(No-go|Marginal), (Tailwind|Crosswind)/);
    await from(launch, 700);
    expect(said()).toBe('No-go, Tailwind');
    await from([launch[0] + 0.5, launch[1] + 0.5], 700);
    expect(said()).toBe('In limits');
  });
  it('depends on the wind at its goal, and not at the landing of the launch', async () => {
    weather({});
    await open();
    /* a field 400 m beside the landing of the launch */
    const own = valueOf(feed.landing(S.site!))!.at;
    const goal: Pos = [own[0] + 4, own[1] + 4];
    /** A strong wind in the lowest air over one place. */
    const with60At = (windy: Pos): Feed =>
      withHours(feed, (known, { at }) => {
        const hour = known && calm(known);
        if (!hour || distance(at, windy) >= 100) return hour;
        const levels = hour.levels.map(level => (level.z < hour.ground + 200 ? { ...level, ...blow(45, 60) } : level));
        return { ...hour, levels };
      });
    S.glide.goal = goal;
    await phone.settle();
    expect(said()).toBe('In limits');
    connect(with60At(goal));
    await phone.settle();
    expect([said(), bars().some(isGreen)]).toEqual(['No-go, Landing wind over limit', false]);
    connect(with60At(own));
    await phone.settle();
    expect([said(), assess(S.site!, S.t).call.reason]).toEqual(['In limits', 'landing-far']);
  });
  it('has no goal within 100 m of its start', async () => {
    weather({});
    await open();
    const [x, y] = valueOf(feed.landing(S.site!))!.at;
    /* one unit is 71 m */
    await from([x + 2, y], 400);
    S.glide.goal = [x, y];
    expect(glideGoal()).toEqual([x, y]);
    await from([x + 1, y], 400);
    expect(glideGoal()).not.toEqual([x, y]);
  });
  it('has the height of the slope at a launch whose ground did not load', async () => {
    weather({});
    const launch = await open();
    await from(launch, 10);
    const { ground } = glideStart()!;
    connect(
      changed(currentFeed(), {
        launches: view => mapReading(feed.launches(view), all => all.map(spot => bareSpot(spot)))
      })
    );
    expect(Math.abs(glideStart()!.ground - ground)).toBeLessThan(30);
  });
  it('has empty bars for hours that are still loading', async () => {
    connect(withHours(feed, (hour, { t }) => (t < 16 ? hour && calm(hour) : undefined)));
    await open();
    const isSoon = bars().map(({ soon }) => soon ?? false);
    expect(isSoon).toEqual(dayHours().map(hour => hour >= 16));
  });
  it('from high above a launch depends on the air there too', async () => {
    weather({ lift: { ...LIFT, top: 2600, base: 2600, clouds: 'cumulus' } });
    const launch = await open();
    expect(said()).toBe('In limits');
    await from(launch, 900);
    expect([said(), barNow().verdict]).toEqual(['No-go, In cloud', 'no']);
  });
  it('without a goal depends on the airspace at its start', async () => {
    weather({});
    const launch = await open();
    const zone = { ...zoneOn(square(launch, 30), { floor: sea(2400) }), id: 'high', name: 'High', cls: 'D' };
    const none = { landing: () => unserved('landings'), landings: () => unserved('landings') } as const;
    connect(changed(currentFeed(), { ...none, airspace: () => ready([zone as unknown as Airspace]) }));
    await from(launch, 10);
    expect(said()).toBe('In limits');
    await from(launch, 900);
    expect(said()).toBe('Marginal, Airspace');
  });
  it('says that it is calculated in still air, and the next one has wind again', async () => {
    weather({});
    await open();
    await phone.go('glide-wind');
    expect([said(), barNow().soft]).toEqual(['In limits, Still air', true]);
    expect(glideShot()!.text).toMatch(/In limits, Still air\..* km\/h, still air\./);
    await phone.go('leave', 'glide');
    expect(said()).toBe('In limits');
  });
  it('has a mark at a start that is no launch', async () => {
    weather({});
    const launch = await open();
    const hasMark = (): boolean => root.querySelector('[data-id="glide-start"]') !== null;
    expect(hasMark()).toBe(false);
    for (const height of [10, 700]) {
      await from([launch[0] + 3, launch[1]], height);
      expect(hasMark(), `${height} m`).toBe(true);
    }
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
    await phone.walk(['route', 'route-load:stubai']);
    S.t = 11.25;
    await phone.settle();
    const flown = routeNow()!;
    const height = heightOn(flown.way, lengthOf(S.route.points.slice(0, 2)));
    await phone.go('route-pick:1', 'route-glide');
    const { alt } = glideNow()!.start;
    /* the route has terrain of a lower resolution */
    expect(Math.abs(alt - height)).toBeLessThan(30);
    expect([S.t, S.site]).toEqual([Math.round(flown.times[1]!), null]);
    await phone.go('back');
    expect([S.pane, S.t]).toEqual(['route', 11.25]);
    await phone.go('route-glide');
    const link = writeLink(S, clockNow());
    await phone.walk([]);
    follow(readLink(link));
    await phone.settle();
    expect(glideNow()!.start.alt).toBeCloseTo(alt, 0);
  });
  it('has the same result on the time bar and in the pane at every hour', async () => {
    /* some hours need a path of their own: the wind turns, and the glide is close to a ridge */
    connect(withHours(feed, (hour, { t }) => hour && calm(hour, { from: (t % 24) * 40, speed: 12 })));
    await phone.walk(['open:elfer', 'glide']);
    const over = { from: { kind: 'spot', at: [196284, 129589] }, goal: [196329, 129659], goalHeight: 50 };
    const seen = new Set<string>();
    for (const startHeight of [50, 180, 400]) {
      Object.assign(S.glide, over, { startHeight });
      S.t = NOON;
      await phone.settle();
      const before = bars();
      for (const [i, hour] of dayHours().entries()) {
        S.t = hour;
        await phone.settle();
        expect([before[i], barNow().verdict], `${hour}:00 from ${startHeight} m`).toEqual([
          barNow(),
          glideNow()!.verdict
        ]);
        seen.add(barNow().verdict);
      }
    }
    expect([...seen].sort()).toEqual(['care', 'no', 'ok']);
  });
  it('is flown in the wind of every place on the way', async () => {
    weather({});
    const launch = await open();
    const { arrivalHeight } = glideNow()!.line!;
    const [x, y] = glideGoal()!;
    const against = blow((Math.atan2(x - launch[0], launch[1] - y) * 180) / Math.PI, 25);
    /* a wind up the valley: against the wing, and not over the launch */
    connect(
      withHours(feed, (known, { at }) => {
        const hour = known && calm(known);
        if (!hour || distance(at, launch) < 1500) return hour;
        const levels = hour.levels.map(level => (level.z < S.site!.alt ? { ...level, ...against } : level));
        return { ...hour, levels };
      })
    );
    await phone.settle();
    expect(arrivalHeight - glideNow()!.line!.arrivalHeight).toBeGreaterThan(40);
    /* below the ground of a coarse model, which has no winds there, it is the lowest one */
    connect(
      withHours(feed, known => {
        const hour = known && calm(known);
        const ground = S.site!.alt + 200;
        return hour && { ...hour, ...against, ground, levels: hour.levels.filter(({ z }) => z > ground) };
      })
    );
    await phone.settle();
    const { line, verdict } = glideNow()!;
    expect([arrivalHeight - line!.arrivalHeight > 40, line!.hasWind, verdict]).toEqual([true, true, 'no']);
  });
});

type Flown = Parameters<typeof lowPlace>[0];
it('names the height at the goal, or why it is not reached', async () => {
  await phone.walk([]);
  S.glide.goalHeight = 50;
  const textOf = (ok: boolean, arrivalHeight: number) => arrivalText({ ok, arrivalHeight, lowest: null } as Flown);
  expect([textOf(true, 304), textOf(false, 304), textOf(false, -20)]).toEqual([
    'arrival 300 m AGL',
    'terrain conflict',
    'goal out of reach'
  ]);
});
describe('the lowest place of a glide', () => {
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
