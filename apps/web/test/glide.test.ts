/** Glides: the same weather as on the page of a launch, in the pane, on the time bar and after a link. */
import { describe, expect, it } from 'vitest';
import { blank, LOADING, mapReading, ready, type Airspace, type Feed } from '@av/feed';
import { bareSpot, distance, glidingAt, IMPERIAL, kmh, lengthOf, passingAt, xy, type Pos, type Spot } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { blow } from '../../../packages/pilot/test/noon.ts';
import { sea, square, zoneOn } from '../../../packages/pilot/test/zones.ts';
import { clockNow } from '../src/core/clock.ts';
import { format } from '../src/core/format.ts';
import { writeLink } from '../src/core/link/index.ts';
import { leaveSections } from '../src/core/navigation.ts';
import { glideWing, S } from '../src/core/state.ts';
import { dayHours } from '../src/core/time.ts';
import { launchesInView } from '../src/map/launches.ts';
import { glideNow, lowPlace } from '../src/glide/model.ts';
import { arrivalText } from '../src/glide/texts.ts';
import { routeNow } from '../src/route/flight.ts';
import { glideShot } from '../src/share/shot/glide.ts';
import {
  barNow,
  barsNow,
  changed,
  eachHour,
  feed,
  find,
  go,
  has,
  headText,
  nameOf,
  open,
  settle,
  tap,
  textOf,
  use,
  withHours
} from './app.ts';
import { finger } from './hand.ts';
import { TOW_FIELD } from './screens.ts';
import { calm, calmWeek, STORM, type Weather } from './weather.ts';

const FOOT = 0.3048;
const isGreen = (): boolean => barsNow().some(({ verdict }) => verdict === 'ok');
/** A goal in the valley that a glide from Elfer reaches. */
const GOAL: Pos = [195_912, 129_480];
/** Opens a glide from Elfer in this weather. Returns the place of the launch. */
async function glideIn(weather: Weather = {}): Promise<Pos> {
  use(calmWeek(weather));
  await open('open:elfer', 'glide');
  return S.site!.at;
}
/** The launch closest to the middle of the first map. */
async function launchInMiddle(): Promise<Spot> {
  await open();
  const away = ({ at }: Spot): number => Math.hypot(at[0] - S.map.x, at[1] - S.map.y);
  return minBy(
    launchesInView().map(({ spot }) => spot),
    away
  )!;
}
async function startFrom([x, y]: Pos, startHeight: number): Promise<void> {
  Object.assign(S.glide, { from: { at: [x, y], spot: null }, startHeight });
  await settle();
}

describe('the verdict', () => {
  it('shows no arrival height or flight time where the wing cannot make headway', async () => {
    const relief = ready({ at: () => 1200 });
    use(changed({ relief: () => relief }, calmWeek({ from: 90, speed: 21, gust: kmh(21) })));
    await open('open:elfer', 'glide');
    S.wing = { ...S.wing, speed: kmh(20) };
    const [x, y] = S.site!.at;
    S.glide.goal = [x + 11, y];
    await startFrom([x + 5, y], 1200);
    expect(glideNow()).toMatchObject({ verdict: 'no', reason: 'slow-ground', line: { ok: false, stoppedAt: 0 } });
    expect(headText()).toContain('No-go, Low ground speed');
    expect(isGreen()).toBe(false);
    expect(has('.glide-picture .flight-line')).toBe(true);
    expect(has('.glide-picture .arrival-line')).toBe(false);
    expect(has('.head .numbers small')).toBe(false);
  });
  it('needs weather even with terrain offline, and keeps a saved forecast or a known no', async () => {
    await glideIn();
    const lost = () => blank('offline');
    use(changed({ online: false, week: lost, along: lost, winds: lost }, calmWeek()));
    await settle();
    expect(glideNow()).toMatchObject({ verdict: 'unknown', reason: 'offline' });
    expect(headText()).toBe('No signal');
    await go(`tap:${GOAL.join()}`);
    expect(glideNow()).toMatchObject({ verdict: 'unknown', reason: 'offline' });
    use(changed({ online: false }, calmWeek()));
    await settle();
    expect(glideNow()!.verdict).toBe('ok');
    use(changed({ online: false, along: lost }, calmWeek(STORM)));
    await settle();
    expect(glideNow()).toMatchObject({ verdict: 'no', reason: 'storm' });
  });
  it('is a no in a storm: from a launch, from a slope beside it, and from the air', async () => {
    await glideIn();
    expect([headText(), isGreen()]).toEqual(['In limits', true]);
    const [x, y] = await glideIn(STORM);
    for (const [aside, height] of [
      [0, 10],
      [0.5, 10],
      [30, 700]
    ] as const) {
      await startFrom([x + aside, y], height);
      expect([headText(), isGreen()]).toEqual(['No-go, Thunderstorm', false]);
    }
  });
  it('depends on the wind at the slope it starts from, but not from high above it', async () => {
    const [x, y] = await glideIn({ from: 225, speed: 20 });
    expect(headText()).toBe('No-go, Tailwind');
    await startFrom([x + 0.5, y + 0.5], 10);
    expect(headText()).toMatch(/^(No-go|Marginal), (Tailwind|Crosswind)/);
    await startFrom([x + 0.5, y + 0.5], 700);
    expect(headText()).toBe('In limits');
  });
  it('depends on the wind at its goal', async () => {
    await glideIn();
    await go(`tap:${GOAL.join()}`);
    expect(headText()).toBe('In limits');
    use(
      withHours((known, { at }) => {
        const hour = known && calm(known);
        if (!hour || distance(at, GOAL) >= 100) return hour;
        const levels = hour.levels.map(level => (level.z < hour.ground + 200 ? { ...level, ...blow(45, 60) } : level));
        return { ...hour, levels };
      })
    );
    await settle();
    expect([headText(), isGreen()]).toEqual(['Elfer, No-go, Goal: Wind over limit', false]);
    await go(find('.head .title').dataset['act']!);
    expect(S.glide.along).toBe(Math.round(glideNow()!.line!.metres));
  });
  it('depends on the cloud and on the airspace at a start in the air', async () => {
    const launch = await glideIn({ lift: { top: 2600, climb: 2, base: 2600, cloudTop: null, clouds: 'cumulus' } });
    expect(headText()).toBe('In limits');
    await startFrom(launch, 900);
    expect([headText(), barNow().verdict]).toEqual(['No-go, In cloud', 'no']);
    const zone = { ...zoneOn(square(launch, 30), { floor: sea(2400) }), id: 'high', name: 'High', cls: 'D' };
    use(changed({ airspace: () => ready([zone as unknown as Airspace]) }, calmWeek()));
    await settle();
    expect(headText()).toBe('Marginal, Airspace');
  });
  it('is the same on the time bar and in the pane at every hour', async () => {
    /* some hours need a path of their own: the wind turns, and the glide is close to a ridge */
    use(eachHour((hour, t) => calm(hour, { from: (t % 24) * 40, speed: 12 })));
    await open('open:elfer', 'glide');
    const from = { at: [196284, 129589], spot: null } as const;
    Object.assign(S.glide, { from, goal: [196329, 129659], startHeight: 180 });
    await settle();
    const before = barsNow();
    for (const [i, hour] of dayHours().entries()) {
      S.t = hour;
      await settle();
      expect([before[i], barNow().verdict], `${hour}:00`).toEqual([barNow(), glideNow()!.verdict]);
    }
    expect(new Set(before.map(({ verdict }) => verdict)).size).toBeGreaterThan(1);
  });
});

it('is flown in the wind of every place on the way', async () => {
  const launch = await glideIn();
  await go(`tap:${GOAL.join()}`);
  const { arrivalHeight } = glideNow()!.line!;
  const [x, y] = GOAL;
  const against = blow((Math.atan2(x - launch[0], launch[1] - y) * 180) / Math.PI, 25);
  const lost = (): number => arrivalHeight - glideNow()!.line!.arrivalHeight;
  /* a wind up the valley: against the wing, and not over the launch */
  use(
    withHours((known, { at }) => {
      const hour = known && calm(known);
      if (!hour || distance(at, launch) < 1500) return hour;
      return { ...hour, levels: hour.levels.map(level => (level.z < S.site!.alt ? { ...level, ...against } : level)) };
    })
  );
  await settle();
  expect(lost()).toBeGreaterThan(40);
  /* below the ground of a coarse model, which has no winds there, it is the lowest one */
  use(
    eachHour(known => {
      const hour = calm(known);
      const ground = S.site!.alt + 200;
      return { ...hour, ...against, ground, levels: hour.levels.filter(({ z }) => z > ground) };
    })
  );
  await settle();
  expect([lost() > 40, glideNow()!.line!.hasWind]).toEqual([true, true]);
});
it('says that it is calculated in still air, and the next one has wind again', async () => {
  await glideIn();
  await go('glide-wind');
  expect([headText(), barNow().soft]).toEqual(['In limits, Still air', true]);
  expect(glideShot()!.text).toMatch(/In limits, Still air\..* km\/h, still air\./);
  await go('leave', 'glide');
  expect(headText()).toBe('In limits');
});
it('opens again from the same place with its goal and its height, also over a route', async () => {
  await glideIn();
  await go(`tap:${GOAL.join()}`, 'dial:startHeight,8');
  const { goal, startHeight } = S.glide;
  expect(startHeight).toBeGreaterThan(50);
  await go('leave', 'glide');
  expect([S.glide.goal, S.glide.startHeight]).toEqual([goal, startHeight]);
  await open(
    'route',
    'route-load:stubai',
    'route-at:3000',
    'route-glide',
    `tap:${GOAL.join()}`,
    'leave',
    'route-glide'
  );
  expect(S.glide.goal).toEqual(GOAL);
});
it('has the same result after its link is opened', async () => {
  for (const weather of [{}, { from: 225, speed: 20 }]) {
    await glideIn(weather);
    await go(`tap:${GOAL.join()}`);
    const result = () => [headText(), Math.round(glideNow()!.line!.arrivalHeight)];
    const own = result();
    await open(writeLink(S, clockNow(), { sent: Date.now() }));
    expect(result()).toEqual(own);
  }
});
it('keeps explicit linked wing settings even when close to the personal wing', async () => {
  await glideIn();
  S.wing = { ratio: 8, speed: kmh(36), sink: 0.2, goalHeight: 100 };
  await go('?glide=47.09860,11.32430&glidePolar=8,36.15,2500,0.24,100');
  expect(S.glide.startHeight).toBe(2500);
  expect(glideWing(S)).toEqual({ ratio: 8, speed: kmh(36.15), sink: 0.24, goalHeight: 100 });
  expect(S.wing).toEqual({ ratio: 8, speed: kmh(36), sink: 0.2, goalHeight: 100 });
  expect(writeLink(S, clockNow())).toContain('glidePolar=8,36.15,2500,0.24,100');
});
it('from a turnpoint starts at the height and the time of the route there', async () => {
  use(calmWeek());
  await open('route', 'route-load:stubai');
  S.t = 11.25;
  await settle();
  const flown = routeNow()!;
  const { z: height } = passingAt(flown, lengthOf(S.route.points.slice(0, 2)));
  await go('route-pick:1', 'route-glide');
  /* on the map the route has its times as before */
  expect(routeNow()!.times).toEqual(flown.times);
  /* the route has terrain of a lower resolution */
  expect(Math.abs(glideNow()!.start.alt - height!)).toBeLessThan(30);
  expect([S.t, S.site]).toEqual([Math.round(flown.times[1]!), null]);
  await go('back');
  expect([S.pane, S.t]).toEqual(['route', 11.25]);
});
it('starts 10 m above a slope and 400 m above a tow field, and has a mark at any other start', async () => {
  const heights = [];
  for (const launch of ['open:elfer', TOW_FIELD]) {
    await open(launch, 'glide');
    heights.push(S.glide.startHeight);
  }
  expect([heights, has('[data-id="glide-start"]')]).toEqual([[10, 400], false]);
  const [x, y] = S.site!.at;
  await startFrom([x + 3, y], 10);
  expect(has('[data-id="glide-start"]')).toBe(true);
});
it('starts at the launch with the ring, or without a launch on the map in its middle', async () => {
  const startNow = async (): Promise<string | undefined> => {
    await go('glide');
    return S.glide.from!.spot?.id;
  };
  const middle = await launchInMiddle();
  await go('open:elfer', 'close');
  leaveSections();
  expect(await startNow()).toBe('elfer');
  /* from another place than the open launch */
  await go('open:elfer', `glide-from:${GOAL.join()}`);
  expect(S.glide.from).toEqual({ at: GOAL, spot: null });
  /* the map has returned from the launch of this route */
  await open('route', 'route-load:rofan', 'close');
  expect(await startNow()).toBe(middle.id);
  const startBeside = async (px: number): Promise<string | undefined> => {
    await open();
    Object.assign(S.map, { x: middle.at[0] + px / 8, y: middle.at[1], k: 8 });
    return startNow();
  };
  expect([await startBeside(100), await startBeside(4000)]).toEqual([middle.id, undefined]);
});
it('starts at the height of a launch whose ground is still loading', async () => {
  const { id } = await launchInMiddle();
  const heightWith = async (isKnown: boolean): Promise<number> => {
    const spots: Feed['launches'] = box =>
      mapReading(feed.launches(box), all => all.map(spot => (spot.id === id && !isKnown ? bareSpot(spot) : spot)));
    use(changed({ launches: spots }));
    await open('glide');
    return S.glide.startHeight;
  };
  expect([await heightWith(true), await heightWith(false)]).toEqual([10, 10]);
});
it('has a start above the ground until the altitude of the ground is known', async () => {
  const [x, y] = xy(47.2, 11.5);
  const start = (): string => textOf('[data-slide="dial:startHeight"] b')!;
  use(changed({ relief: () => LOADING, launches: () => ready([]) }));
  await open(`glide-from:${x},${y}`);
  expect(start()).toBe('+300m');
  use(changed({ launches: () => ready([]) }));
  await settle();
  expect(start()).toMatch(/^\d{4}m$/);
});
it('goes to the next round value in the direction of a tap', async () => {
  await glideIn();
  S.units = IMPERIAL;
  const after = async (id: string, feet: number, by: 1 | -1): Promise<string> => {
    Object.assign(S.glide, { startHeight: feet * FOOT - S.site!.alt });
    S.wing = { ...S.wing, goalHeight: 50 };
    await settle();
    await go(`dial:${id},${by}`);
    return textOf(`[data-slide="dial:${id}"] b`)!;
  };
  expect([await after('startHeight', 8650, -1), await after('startHeight', 8650, 1)]).toEqual(['8600ft', '8800ft']);
  /* 8620 is shown as 8600 */
  expect([await after('startHeight', 8620, -1), await after('startHeight', 8620, 1)]).toEqual(['8400ft', '8800ft']);
  expect([await after('goalHeight', 8650, -1), await after('goalHeight', 8650, 1)]).toEqual(['+100ft', '+200ft']);
});
it('has the values at the wing, which a drag on the side view moves', async () => {
  await glideIn();
  await go(`tap:${GOAL.join()}`);
  const { line } = glideNow()!;
  const [picture, values] = [find('.glide-picture'), (): string => textOf('.values')!];
  const start = values();
  expect(start).toMatch(/^1800 m\+10 m AGL/);
  picture.getBoundingClientRect = () => new DOMRect(0, 500, 390, 136);
  finger(picture).down(100, 560).to(140, 562).to(206, 562).up();
  await settle();
  const { metres, z } = glidingAt(line!, S.glide.along!);
  expect(metres / line!.metres).toBeCloseTo(0.5);
  expect([values().startsWith(format().height(z)), has('[data-id=wing]')]).toEqual([true, true]);
  await go('glide-rest');
  expect([values(), has('[data-id=wing]')]).toEqual([start, false]);
});
it('has the forecast at the goal, and comes back with the goal', async () => {
  await glideIn();
  await go(`tap:${GOAL.join()}`);
  await tap('[data-id="glide-goal"]');
  expect([S.pane, S.site!.id]).toEqual(['launch', expect.not.stringMatching('elfer')]);
  await go('leave');
  expect([S.pane, S.glide.goal, S.glide.from!.spot?.id]).toEqual(['glide', GOAL, 'elfer']);
  /* a launch beside it has a mark of its own */
  const [x, y] = await glideIn();
  await go(`tap:${x + 8},${y}`, 'glide-goal');
  expect(S.site!.id).not.toBe('elfer');
});
it('has empty bars for hours that are still loading', async () => {
  use(withHours((hour, { t }) => (t < 16 ? hour && calm(hour) : undefined)));
  await open('open:elfer', 'glide');
  expect(barsNow().map(({ soon }) => soon ?? false)).toEqual(dayHours().map(hour => hour >= 16));
});

describe('the result', () => {
  type Flown = Parameters<typeof lowPlace>[0];
  it('is the height at the goal, or why that is not reached', async () => {
    await open();
    const result = (ok: boolean, arrivalHeight: number) =>
      arrivalText({ ok, arrivalHeight, stoppedAt: null, lowest: null } as Flown);
    expect([result(true, 304), result(false, 304), result(false, -20)]).toEqual([
      'arrival 300 m AGL',
      'terrain conflict',
      'goal out of reach'
    ]);
  });
  it('marks the lowest place if it is less than 250 m above the ground, with the colour that it gives the glide', async () => {
    await open();
    S.wing = { ...S.wing, goalHeight: 100 };
    const marked = (height: number, more: Partial<Flown> = {}) => {
      const lowest = { height, metres: 900, at: [0, 0] as const };
      return lowPlace({ ok: true, arrivalHeight: 600, stoppedAt: null, lowest, ...more } as Flown)?.verdict;
    };
    expect([marked(260), marked(240), marked(90), marked(40)]).toEqual([undefined, null, null, 'care']);
    expect([marked(240, { arrivalHeight: 200 }), marked(40, { ok: false })]).toEqual([undefined, 'no']);
    /* the glide is too short, so this place is not the reason */
    expect(marked(20, { ok: false, arrivalHeight: 60 })).toBe('care');
  });
});
it('has a title and the reason without a listed launch at its start', async () => {
  await open('here:196000,129000', 'glide', 'tap:195980,129040');
  await open(writeLink(S, clockNow()));
  expect([textOf('.head h1'), nameOf('.head .sign')]).toEqual(['Glide', 'Goal out of reach']);
});
it('has its start, its settings and the distance of the goal before the terrain has loaded', async () => {
  use(changed({ relief: () => LOADING }));
  await open('open:elfer');
  const length = format().distance(distance(S.site!.at, GOAL));
  await go('glide');
  expect([textOf('.head h1'), nameOf('.tap-hint .sign')]).toEqual(['Elfer', 'Tap the map: goal']);
  await tap('[aria-label="Glide ratio: more"]');
  expect(S.wing.ratio).toBe(8.5);
  await go(`tap:${GOAL.join()}`);
  expect([textOf('.head .numbers'), has('.picture-wait')]).toEqual([length, true]);
});
it('has its dials open until it has a goal, and then behind one button', async () => {
  await glideIn({});
  const dials = (): boolean => has('.dials');
  const before = dials();
  await go(`tap:${GOAL.join()}`);
  const folded = dials();
  await go('glide-tune');
  expect([before, folded, dials()]).toEqual([true, false, true]);
});
it('names the wind along the way', async () => {
  const [x, y] = await glideIn({ from: 270, speed: 12, gust: kmh(14) });
  const windTo = async (goal: Pos): Promise<string> => {
    Object.assign(S.glide, { goal, tuned: true });
    await settle();
    return find('[data-act=glide-wind]').getAttribute('aria-label')!;
  };
  expect([await windTo([x + 30, y]), await windTo([x - 30, y])]).toEqual([
    expect.stringMatching(/^Tailwind/),
    expect.stringMatching(/^Headwind/)
  ]);
});
