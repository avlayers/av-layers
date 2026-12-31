/** Routes: the weather at every place on the way at the hour it is reached. */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, mapReading, ready, unserved, valueOf, type Feed } from '@av/feed';
import {
  distance,
  isDark,
  kmh,
  latLon,
  lengthOf,
  passingAt,
  pointName,
  step,
  WAITING,
  type Pos,
  IMPERIAL,
  type Settled
} from '@av/pilot';
import { blow, noon } from '../../../packages/pilot/test/noon.ts';
import { clockNow, msOf, timeText } from '../src/core/clock.ts';
import * as files from '../src/core/files.ts';
import { beat, drawNow, render } from '../src/core/frames.ts';
import { S } from '../src/core/state.ts';
import { lastHour } from '../src/core/time.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { briefCall } from '../src/route/brief.ts';
import { flight, landsAt, reasonAt, routeNow, verdictAlong } from '../src/route/flight.ts';
import { waveThrough, windNear } from '../src/route/wave/cut.ts';
import { wavePicture } from '../src/route/wave/picture.ts';
import {
  barNow,
  changed,
  eachHour,
  feed,
  find,
  fullFeed,
  go,
  has,
  headText,
  nameOf,
  NOON,
  open,
  setLine,
  settle,
  textOf,
  use,
  withHours
} from './app.ts';
import { calm, calmWeek, fly, STORM, type Weather } from './weather.ts';

const line = (): readonly Pos[] => S.route.points;
describe('the verdict', () => {
  it('puts a landing warning at the goal and shows its weather when selected', async () => {
    await fly();
    const goal = line().at(-1)!;
    const clear = noon({ speed: 0 });
    const storm = noon(STORM);
    use(changed({ along: () => ready({ at: at => (distance(at, goal) < 100 ? storm : clear) }) }, calmWeek()));
    const flown = routeNow()!;
    expect(flown.reason).toBe('storm');
    const where = reasonAt(flown, flown.worst!);
    expect(where).toBe(flown.metres);
    const there = passingAt(flown, Math.round(where));
    expect(there.stretch.air?.hour.storm).toBe(storm.storm);
    expect(there.t).toBe(landsAt(flown));
  });
  it('rechecks the last glide when only the extra sink changes', async () => {
    await fly();
    const start = line()[0]!;
    const points = [start, step(start, 90, 12_100)];
    const first = noon({ speed: 0, ground: 1200 });
    const rest = { ...first, lift: { ...first.lift, top: null, climb: 0 } };
    use(
      changed(
        {
          relief: () => ready({ at: () => 1200 }),
          along: () => ready({ at: at => (distance(at, start) < 740 ? first : rest) }),
          airspace: () => ready([])
        },
        calmWeek()
      )
    );
    expect(flight(points, NOON)!.verdict).toBe('ok');
    S.wing = { ...S.wing, sink: 1 };
    expect(flight(points, NOON)).toMatchObject({ verdict: 'no', reason: 'no-lift' });
  });
  it('needs a launch in limits, and follows the limits of the pilot', async () => {
    expect([(await fly({ speed: 20 })).verdict, headText()]).toEqual([
      'ok',
      expect.stringMatching(/^Route, .*, In limits$/)
    ]);
    S.limits = { ...S.limits, wind: kmh(10) };
    await settle();
    expect(routeNow()!.verdict).toBe('no');
    const { verdict, reason, worst } = await fly({ from: 225, speed: 20 });
    expect([verdict, reason, distance(worst!.middle, line()[0]!)]).toEqual(['no', 'behind', 0]);
    expect(barNow()).toMatchObject({ verdict: 'no', name: 'Tailwind' });
    /* 70 m beside the launch, and 200 m */
    expect([
      (await fly({ from: 225, speed: 12 }, 1)).reason,
      (await fly({ from: 225, speed: 12 }, 3)).worst!.metres
    ]).toEqual(['behind', 0]);
  });
  it('is incomplete if its launch is not known, and while its start is dragged', async () => {
    const UNCHECKED = { verdict: 'ok', reason: 'start-unchecked', soft: true };
    await fly();
    use(changed({ launches: () => blank('failed') }, calmWeek()));
    await settle();
    expect(routeNow()).toMatchObject(UNCHECKED);
    await fly();
    const { points } = S.route;
    const [start, ...rest] = points;
    const moved: Pos = [start![0] + 9, start![1]];
    Object.assign(S.route, { isDragged: true, history: [{ points, name: '' }], points: [moved, ...rest] });
    await settle();
    expect(routeNow()).toMatchObject(UNCHECKED);
  });
  it('has the weather and the light of the minute that each place is flown', async () => {
    /* rain from 13:00 to 14:00, the value of 14:00 */
    const rainAt = (t: number): number => (t % 24 > 13 && t % 24 <= 14 ? 3 : 0);
    const { stretches } = await fly(eachHour((hour, t) => calm(hour, { rain: rainAt(t) })));
    expect(stretches.map(({ reason }) => reason === 'rain')).toEqual(stretches.map(({ t }) => rainAt(t) > 0));
    const starts = [12.25, 13, 13.5, 14.25].map(start => flight(line(), start)!.reason);
    expect(starts).toEqual([null, 'rain', 'rain', null]);
    /* the time bar has the verdict of the exact start too */
    S.t = 14.25;
    await settle();
    expect([barNow().verdict, routeNow()!.verdict]).toEqual(['ok', 'ok']);
    /* it takes an hour, and ends after the twilight */
    S.route.speed = kmh(6);
    const late = flight(line(), 20)!.stretches;
    const isLate = late.map(({ reason }) => reason === 'dark');
    expect(isLate).toEqual(late.map(({ middle, t }) => isDark(latLon(middle), msOf(t))));
    expect(new Set(isLate).size).toBe(2);
  });
  it('has beside it on the time bar the mean lift of the places where that is known', async () => {
    const { metres } = await fly();
    const [start] = line();
    const lift = { top: 1800, climb: 2, base: null, cloudTop: null, clouds: 'none' } as const;
    const knownWithin = async (reach: number) => {
      const some = withHours((hour, { at }) => {
        const isKnown = distance(at, start!) < reach;
        return hour && calm(hour, { lift: isKnown ? lift : { ...lift, top: null, climb: null } });
      });
      use(changed({ relief: () => ready({ at: () => 1000 }) }, some));
      await settle();
      const { climb, height } = barNow();
      return { climb, height, tops: new Set(routeNow()!.stretches.map(({ top }) => top)).size };
    };
    const everywhere = await knownWithin(Infinity);
    expect(everywhere).toMatchObject({ climb: 2, tops: 1 });
    expect(await knownWithin(metres / 4)).toEqual({ ...everywhere, tops: 2 });
  });
  it('in the list of saved routes is the one that the route has once it is open', async () => {
    for (const t of [NOON - 1, 24 + NOON, 48 + NOON + 2]) {
      await open('route', 'route-page:saved');
      S.t = t;
      await settle();
      const verdictsOf = (judge: (points: readonly Pos[]) => Settled) =>
        S.routes.map(({ name, points }) => `${name}: ${judge(points).verdict}`);
      verdictsOf(verdictAlong);
      await settle();
      expect(verdictsOf(briefCall)).toEqual(verdictsOf(verdictAlong));
    }
  });
  it('in the list of saved routes has the weather of every place at the hour it is reached', async () => {
    await open();
    const [start] = S.routes[0]!.points;
    const isFarther = (at: Pos): boolean => distance(at, start!) > 5000;
    const markWith = async (isStormy: (at: Pos, t: number) => boolean): Promise<string | undefined> => {
      use(withHours((hour, { at, t }) => hour && calm(hour, isStormy(at, t) ? STORM : {})));
      await open('route', 'route-page:saved');
      return find('.route-row .mark').dataset['verdict'];
    };
    expect([
      await markWith(() => false),
      await markWith((at, t) => isFarther(at) && t === NOON),
      await markWith((_, t) => t > NOON)
    ]).toEqual(['ok', 'no', 'no']);
  });
  const clear = { storm: 0 } as const;
  it.each([
    ['storm on return', clear, STORM, 'no'],
    ['clear', clear, clear, 'ok'],
    ['storm at launch', STORM, clear, 'no'],
    ['missing on return', clear, null, 'unknown']
  ] as const)('checks both visits to the same place on a saved route: %s', async (_, launch, landing, verdict) => {
    await open();
    const points = S.routes.find(route => route.id === 'stubai')!.points.slice(0, 3);
    use(
      withHours((hour, { at, t }) => {
        const visit = t === NOON ? launch : landing;
        const weather = distance(at, points[0]!) < 3000 ? visit : clear;
        return hour && weather && calm(hour, weather);
      })
    );
    S.routes = [{ id: 'return', name: 'Return', points }];
    await go('route', 'route-page:saved');
    const row = find('.route-row .mark').dataset['verdict'];
    await go('route-load:return');
    const flown = routeNow()!;
    expect(flown.stretches.at(-1)!.landing?.air?.hour.storm).toBe(landing?.storm);
    expect([row, flown.verdict]).toEqual([verdict, verdict]);
    if (verdict === 'no') expect([briefCall(points).reason, flown.reason]).toEqual(['storm', 'storm']);
  });
  it('checks the inbound hour on a retraced leg within eight weather reads', async () => {
    await open();
    const start = S.routes.find(route => route.id === 'stubai')!.points[0]!;
    const source = withHours((hour, { at, t }) => {
      const metres = distance(at, start);
      return hour && calm(hour, metres > 8000 && metres < 9000 && t > NOON ? STORM : {});
    });
    const hoursAt = vi.fn(source.hoursAt);
    use(changed({ hoursAt }, source));
    const points = [start, step(start, 90, 30_000), start];
    expect(briefCall(points)).toMatchObject({ verdict: 'no', reason: 'storm' });
    expect(hoursAt).toHaveBeenCalledTimes(8);
  });
  it('waits for the weather on the way', async () => {
    const source = calmWeek();
    await fly(source);
    const untilNoon: Feed['along'] = (...how) =>
      mapReading(source.along(...how), ({ at }) => ({
        at: (place, ms) => (clockNow().t(ms) > NOON ? undefined : at(place, ms))
      }));
    use(changed({ along: untilNoon }, source));
    expect([routeNow(), verdictAlong(line())]).toEqual([null, WAITING]);
  });
  it('is dashed on the map where a check was not possible', async () => {
    const dashes = async (weather: Weather): Promise<boolean> => {
      await fly(weather);
      const setLineDash = vi.fn();
      const stage = mapStage()!;
      Object.assign(stage.sheet('lines'), { setLineDash });
      stage.draw();
      return setLineDash.mock.calls.some(([dash]) => (dash as readonly number[]).length > 0);
    };
    expect([await dashes({}), await dashes({ risks: null })]).toEqual([false, true]);
  });
});

describe('the pages', () => {
  it('have the wind on every leg', async () => {
    const EAST = ['route', setLine([195_900, 128_900], [196_000, 128_900]), 'route-page:legs'];
    const legIn = async (from: number): Promise<readonly unknown[]> => {
      use(calmWeek({ from, speed: 18 }));
      await open(...EAST);
      return [/(\w+) 18/.exec(nameOf('.leg')!)?.[1], find('.leg > span').dataset['verdict']];
    };
    expect([await legIn(90), await legIn(270)]).toEqual([
      ['headwind', 'care'],
      ['tailwind', undefined]
    ]);
  });
  it('have a cut through the wave with its ends, its length, its start and the true winds', async () => {
    use(fullFeed);
    await open('route', 'route-load:stubai');
    S.t = 24 + 15;
    const wave = valueOf(waveThrough(line()[0]!))!;
    const svg = wavePicture(wave, 360);
    const texts = [...svg.matchAll(/<text class="number"[^>]*>([^<]+)</g)].map(([, text]) => text);
    expect(texts).toEqual([pointName(wave.from), '26.0 km', pointName(wave.from + 180)]);
    const turned = [...svg.matchAll(/rotate\(([\d.-]+)\)[^>]*><path class="wind-arrow/g)].map(([, turn]) =>
      Number(turn)
    );
    expect(turned).toEqual([3000, 4000, 5000, 6000].map(z => expect.closeTo(windNear(wave.at, z)!.from + 180, 0)));
    const still = { ...wave, columns: wave.columns.map(column => ({ ...column, rise: column.rise.map(() => 0.05) })) };
    expect([svg, wavePicture(still, 360)].map(one => one.includes('No wave'))).toEqual([false, true]);
    /* back-flow near the ground is a rotor, whatever is known of the vertical wind */
    const back = still.columns.map((column, i) =>
      i === 4 ? { ...column, along: column.along.map(() => -2) } : column
    );
    const without = (gone: (i: number) => boolean): string =>
      wavePicture(
        { ...still, columns: back.map((one, i) => (gone(i) ? { ...one, rise: one.rise.map(() => null) } : one)) },
        360
      );
    const seen = (one: string): readonly boolean[] =>
      ['No wave', 'class="hatch"', 'Rotor'].map(sign => one.includes(sign));
    expect([without(() => false), without(i => i < 3), without(() => true)].map(seen)).toEqual([
      [true, false, true],
      [false, true, true],
      [false, true, true]
    ]);
    const [low, ...others] = still.columns[0]!.rise;
    const holed = { ...still, columns: [{ ...still.columns[0]!, rise: [null, ...others] }, ...still.columns.slice(1)] };
    expect([low, ...seen(wavePicture(holed, 360)).slice(0, 2)]).toEqual([0.05, false, true]);
  });
  it('name the model of a wave that is not that of the winds, and leave these out', async () => {
    const winds = async (model: string): Promise<readonly unknown[]> => {
      const cut: Feed['cut'] = (...how) =>
        mapReading(fullFeed.cut(...how), ({ run, columns }) => ({ run: { ...run, model, name: 'Other' }, columns }));
      use(changed({ cut }, fullFeed));
      await open('route', 'route-load:stubai');
      const svg = wavePicture(valueOf(waveThrough(line()[0]!))!, 360);
      return [svg.includes('wind-arrow'), svg.includes('>Other<')];
    };
    const own = valueOf(fullFeed.runs(latLon(line()[0]!)))![0]!.model;
    expect([await winds(own), await winds('rrfs-other')]).toEqual([
      [true, false],
      [false, true]
    ]);
  });
  it('say that there is no wave data where no model has a vertical wind', async () => {
    use(changed({ cut: () => unserved('wave') }));
    await open('route', 'route-load:stubai', 'route-page:wave');
    expect(textOf('.wave-blank')).toBe('No wave data');
  });
  it('tell the driver the time by the length of the route, then the calculated one, with room on both sides', async () => {
    const time = (): string => textOf('.pickup-when b')!;
    const inTens = (t: number): string => timeText(Math.round(t * 6) / 6);
    use(changed({ along: () => LOADING }));
    await open('route', 'route-load:rofan');
    /* slow enough that the wind changes the result */
    S.route.speed = 3;
    await go('show:pickup');
    const byLength = NOON + lengthOf(line()) / S.route.speed / 3600;
    expect(time()).toBe(inTens(byLength));
    use(feed);
    await settle();
    const landing = landsAt(routeNow()!);
    expect([time(), time() === inTens(byLength)]).toEqual([inTens(landing), false]);
    const minutes = [...textOf('.pickup-when')!.matchAll(/(\d+):(\d+)/g)].map(
      ([, h, min]) => Number(h) * 60 + Number(min)
    );
    const [at, from, to] = minutes as [number, number, number];
    expect([at - from >= 20, to - at >= 20]).toEqual([true, true]);
  });
  it('open the forecast at a turnpoint for the time of arrival, and then have their own start again', async () => {
    use(calmWeek());
    await open('open:elfer');
    S.probe = 2400;
    await go('route', 'route-load:rofan');
    S.t = 11.25;
    await settle();
    const arrival = routeNow()!.times[2]!;
    const { z } = passingAt(routeNow()!, lengthOf(line().slice(0, 3)));
    await go('route-pick:2', 'route-here');
    expect([S.pane, S.t, S.probe]).toEqual(['launch', Math.round(arrival), z]);
    await go('back');
    expect([S.pane, S.t]).toEqual(['route', 11.25]);
    await go('leave');
    expect([S.pane, S.probe]).toEqual(['launch', 2400]);
    await go('route');
    /* after the last hour of the time bar */
    S.t = lastHour();
    await settle();
    expect(routeNow()!.times[2]).toBeGreaterThan(lastHour() + 0.5);
    await go('route-pick:2', 'route-here');
    expect(S.t).toBe(lastHour());
  });
});

it('has its whole line in the side view, also with lift to 5,600 m', async () => {
  await fly({ lift: { top: 5600, climb: 3, base: null, cloudTop: null, clouds: 'none' } });
  const drawn = find('.route-side path.route-line:not(.halo)').getAttribute('d')!;
  const heights = [...drawn.matchAll(/[ML][\d.-]+ ([\d.-]+)/g)].map(([, y]) => Number(y));
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(0);
});
it('changes its speed with every tap in the unit of the pilot', async () => {
  await open('route', 'route-load:stubai');
  S.units = IMPERIAL;
  const speeds = new Set<string | null>();
  for (let i = 0; i < 4; i++) {
    await go('route-speed:1');
    speeds.add(nameOf('.speed'));
  }
  expect(speeds.size).toBe(4);
});
it('offers to take back a deletion until the next change', async () => {
  await open('route', 'route-load:stubai', 'route-page:saved', 'route-forget:rofan');
  const offer = (): boolean => has('[role=status] [data-act="route-undo"]');
  const before = offer();
  await go('route-turn');
  expect([before, offer()]).toEqual([true, false]);
});
it('caches the route profile when airspace is offline or loading', async () => {
  await fly();
  use(changed({ airspace: () => blank('offline') }, calmWeek()));
  await settle();
  const profileSvg = (): Element => find('.route-side > svg:first-child');
  const firstChild = profileSvg().firstChild;
  const wingBefore = find('.route-side > svg.wing-over').innerHTML;

  S.route.along = routeNow()!.metres * 0.5;
  beat();
  await settle();
  expect(profileSvg().firstChild).toBe(firstChild);
  expect(find('.route-side > svg.wing-over').innerHTML).not.toBe(wingBefore);

  render();
  drawNow();
  expect(profileSvg().firstChild).toBe(firstChild);
});
it('has the wind at a landing from above the ground there, not the one at 10 m', async () => {
  const { reason } = await fly(
    eachHour(hour => ({ ...calm(hour), levels: calm(hour).levels.map(level => ({ ...level, ...blow(45, 60) })) }))
  );
  expect(reason).toMatch(/^(wind|aloft)/);
});

it('sends the launch height to the instrument even when relief disagrees', async () => {
  await fly(changed({ relief: () => ready({ at: () => 1200 }) }, calmWeek()));
  const saved = vi.spyOn(files, 'saveFile').mockImplementation(() => {});
  try {
    await go('route-page:send', 'route-file:xctsk');
    expect(saved).toHaveBeenCalledOnce();
    const [file, name] = saved.mock.calls[0]!;
    expect(name).toBe('route.xctsk');
    expect(file.type).toBe('application/xctsk');
    expect(JSON.parse(await file.text()).turnpoints[0].waypoint).toMatchObject({ name: 'Elfer', altSmoothed: 1790 });
  } finally {
    saved.mockRestore();
  }
});
