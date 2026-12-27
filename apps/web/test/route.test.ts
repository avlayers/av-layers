/** Routes: the weather at every place on the way at the hour it is reached. */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, mapReading, valueOf, type Feed } from '@av/feed';
import {
  distance,
  isDark,
  kmh,
  latLon,
  lengthOf,
  passingAt,
  pointName,
  WAITING,
  wayReason,
  xy,
  type Pos,
  type Settled
} from '@av/pilot';
import { climbAt } from '@av/sky';
import { blow } from '../../../packages/pilot/test/noon.ts';
import { rows, type Row } from '../src/board/rows.ts';
import { assessNow } from '../src/core/assessment.ts';
import { clockNow, msOf, timeText } from '../src/core/clock.ts';
import { format } from '../src/core/format.ts';
import { S } from '../src/core/state.ts';
import { hourOf, lastHour } from '../src/core/time.ts';
import { drawnColours } from '../src/map/colours.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { briefCall } from '../src/route/brief.ts';
import { flight, landsAt, routeNow, verdictAlong, wingNow } from '../src/route/flight.ts';
import { metresUnder } from '../src/route/profile.ts';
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
  pass,
  setLine,
  settle,
  textOf,
  use,
  withHours
} from './app.ts';
import { finger } from './hand.ts';
import { calm, calmWeek, STORM, type Weather } from './weather.ts';

const line = (): readonly Pos[] => S.route.points;
/** A triangle from Elfer, or from a place beside it, in this weather. */
async function fly(weather: Weather | Feed = {}, aside = 0) {
  use('week' in weather ? (weather as Feed) : calmWeek(weather));
  await open('open:elfer');
  const [x, y] = S.site!.at;
  await go('route', setLine([x + aside, y], [x + 40, y + 60], [x + 5, y + 70]));
  return routeNow()!;
}

describe('the verdict', () => {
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
    const late = flight(line(), 20, kmh(6))!.stretches;
    const isLate = late.map(({ reason }) => reason === 'dark');
    expect(isLate).toEqual(late.map(({ middle, t }) => isDark(latLon(middle), msOf(t))));
    expect(new Set(isLate).size).toBe(2);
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
    expect(texts).toEqual([pointName(wave.from), '26 km', pointName(wave.from + 180)]);
    const turned = [...svg.matchAll(/rotate\(([\d.-]+)\)[^>]*><path class="wind-arrow/g)].map(([, turn]) =>
      Number(turn)
    );
    expect(turned).toEqual([3000, 4000, 5000, 6000].map(z => expect.closeTo(windNear(wave.at, z)!.from + 180, 0)));
    const still = { ...wave, columns: wave.columns.map(column => ({ ...column, rise: column.rise.map(() => 0.05) })) };
    expect([svg, wavePicture(still, 360)].map(one => one.includes('No wave'))).toEqual([false, true]);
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
    await open('route', 'route-load:rofan');
    S.t = 11.25;
    await settle();
    const arrival = routeNow()!.times[2]!;
    const { z } = passingAt(routeNow()!, lengthOf(line().slice(0, 3)));
    await go('route-pick:2', 'route-here');
    expect([S.pane, S.t, S.probe]).toEqual(['launch', Math.round(arrival), z]);
    await go('back');
    expect([S.pane, S.t]).toEqual(['route', 11.25]);
    /* after the last hour of the time bar */
    S.t = lastHour();
    await settle();
    expect(routeNow()!.times[2]).toBeGreaterThan(lastHour() + 0.5);
    await go('route-pick:2', 'route-here');
    expect(S.t).toBe(lastHour());
  });
});

it('has the wind at a landing from above the ground there, not the one at 10 m', async () => {
  const { reason } = await fly(
    eachHour(hour => ({ ...calm(hour), levels: calm(hour).levels.map(level => ({ ...level, ...blow(45, 60) })) }))
  );
  expect(reason).toMatch(/^(wind|aloft)/);
});

describe('the wing', () => {
  const profile = (): HTMLElement => {
    const picture = find('[data-slide^=route]');
    picture.getBoundingClientRect = () => new DOMRect(0, 500, 390, 132);
    return picture;
  };
  /** The middle of the line in the profile. */
  const middle = Array.from({ length: 390 }, (_, x) => x).find(x => metresUnder(x, 390, 1) >= 0.5)!;
  const wingMark = (): HTMLElement => find('[data-id=wing]');
  it('moves along the route with a drag on the profile, and not the time', async () => {
    await fly();
    const { metres } = routeNow()!;
    expect(has('[data-id=wing]')).toBe(false);
    const hand = finger(profile()).down(100, 560).to(140, 562).to(middle, 562);
    await settle();
    expect([S.route.along! / metres, S.t]).toEqual([expect.closeTo(0.5, 2), NOON]);
    const { t, z, at, stretch } = wingNow()!;
    const { clock, height, climb } = format();
    const time = clock(hourOf(t));
    const values = textOf('.values');
    expect(values).toMatch(new RegExp(`^${time}.*${height(z!)}.*${climb(climbAt(stretch.air!.lift, z!))}`));
    hand.up();
    await settle();
    expect([textOf('.values'), textOf('[data-id=wing] span')]).toEqual([values, time]);
    await go('route-here');
    expect([S.pane, S.t, distance(S.site!.at, at) < 1]).toEqual(['launch', Math.round(t), true]);
    await go('back', 'route-pick:');
    expect([S.route.along, has('[data-id=wing]'), S.t]).toEqual([null, false, NOON]);
  });
  it('has the verdict of the air at its height in the forecast there, not that of a launch', async () => {
    const { metres } = await fly({ from: 90, speed: 20 });
    const verdicts = [];
    for (const share of [0.3, 0.7]) {
      await go(`route-at:${share * metres}`);
      const { at, z } = wingNow()!;
      await go('route-here');
      const { call } = assessNow(S.site!);
      expect(S.site!.aloft).toBe(z);
      await go('back', `here:${at.join()}`);
      verdicts.push([call.verdict, assessNow(S.site!).call.verdict]);
      await go('back', 'route-pick:');
    }
    expect(verdicts.map(([air]) => air)).toEqual(['ok', 'ok']);
    expect(verdicts.map(([, launch]) => launch)).toEqual(['care', 'care']);
  });
  it('goes to the place of a tap on the profile', async () => {
    await fly();
    finger(profile()).down(middle, 562).up();
    await settle();
    expect(S.route.along! / routeNow()!.metres).toBeCloseTo(0.5, 2);
  });
  it('is as high as it gets in the airspace that the route is warned of', async () => {
    use(calmWeek());
    const [TELFS, KREUZJOCH] = [xy(47.333, 11.1024), xy(47.1451, 11.3078)];
    await open('route', setLine(TELFS, KREUZJOCH));
    const { worst } = routeNow()!;
    await go(find('.values button').dataset['act']!);
    const { stretch, z } = wingNow()!;
    expect([worst!.reason, stretch.metres]).toEqual(['airspace', worst!.metres]);
    const heights = [0.1, 0.5, 0.9].map(share => passingAt(routeNow()!, stretch.metres + share * stretch.length).z!);
    expect(z).toBeGreaterThanOrEqual(Math.max(...heights));
    expect(find('.values em').dataset['verdict']).toBe('care');
  });
  it('moves with the arrow keys, and along the line on the map', async () => {
    await fly();
    const { metres } = routeNow()!;
    const keep = (): number => Math.round((S.route.along! / metres) * 40) / 40;
    S.route.along = metres / 2;
    await settle();
    profile().focus();
    profile().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await settle();
    expect([keep(), profile().getAttribute('aria-valuetext')]).toEqual([
      0.525,
      expect.stringMatching(/ km, \d\d:\d\d$/)
    ]);
    const stage = mapStage()!;
    const [x, y] = stage.at(...line()[1]!);
    finger(wingMark()).down(100, 100).to(120, 120).to(x, y).up();
    await settle();
    expect(S.route.along! / distance(line()[0]!, line()[1]!)).toBeCloseTo(1, 1);
    expect(S.route.points).toHaveLength(3);
  });
  it('flies from its place to the landing, and from the start the next time', async () => {
    await fly();
    S.still = false;
    const { metres } = routeNow()!;
    S.route.along = metres / 2;
    await go('play');
    expect([S.play, S.route.along > metres / 2, S.t]).toEqual([true, true, NOON]);
    await pass(14_000, 200);
    expect([S.play, S.route.along, S.t]).toEqual([false, metres, NOON]);
    expect(textOf('[data-id=wing] span')).toBe(format().clock(hourOf(landsAt(routeNow()!))));
    await go('play');
    expect([S.play, S.route.along < metres / 10]).toEqual([true, true]);
    finger(profile()).down(100, 560).to(140, 562).to(middle, 562).up();
    await settle();
    expect([S.play, S.route.along / metres]).toEqual([false, expect.closeTo(0.5, 2)]);
  });
  it('takes the map and the list with it: they have the hour at its place', async () => {
    await open('route', 'route-load:rofan');
    await go('layer:top');
    expect(drawnColours()!.key).toContain(`|${NOON}|`);
    S.route.along = routeNow()!.metres;
    await settle();
    const hour = Math.floor(wingNow()!.t);
    expect(hour).toBeGreaterThan(NOON);
    expect(drawnColours()!.key).toContain(`|${hour}|`);
    const [{ spot, assessment }] = rows(false).shown as [Row];
    expect(assessment).toEqual(assessNow(spot, hour));
  });
  it('has the values of a turnpoint too, and of a leg with the table still open', async () => {
    await fly();
    const [, first] = routeNow()!.times;
    const time = format().clock(hourOf(first!));
    await go('route-pick:1');
    expect(textOf('.values')).toMatch(new RegExp(`^${time}`));
    await go('route-pick:', 'route-page:legs');
    await go(find('.leg').dataset['act']!);
    expect([S.page, find('.leg').getAttribute('aria-current'), textOf('.values') !== '']).toEqual([
      'legs',
      'step',
      true
    ]);
  });
  it('goes away before the page and the pane with every step back', async () => {
    await open('route', 'route-load:stubai', 'route-page:legs', 'route-at:9000');
    const steps: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      await go('back');
      steps.push([S.pane, S.page, S.route.along]);
    }
    expect(steps).toEqual([
      ['route', 'legs', null],
      ['route', null, null],
      [null, null, null]
    ]);
  });
  it('stays at its place on another line, also after undo, and leaves with the selection of a turnpoint', async () => {
    await fly();
    const { metres } = routeNow()!;
    await go('route-at:1000');
    const { at } = wingNow()!;
    await go('route-turn');
    expect([S.route.along! + 1000, distance(wingNow()!.at, at)]).toEqual([
      expect.closeTo(metres, -1),
      expect.closeTo(0, -1)
    ]);
    await go('route-undo', 'route-page:legs');
    expect(S.route.along).toBe(1000);
    await go('route-pick:1');
    expect(S.route.along).toBeNull();
  });
  it('goes to the warning with a tap on its leg, and names it', async () => {
    await open('route', 'route-load:stubai', 'route-page:legs');
    const [start] = line();
    use(withHours((hour, { at }) => hour && calm(hour, distance(at, start!) > 5000 ? STORM : {})));
    await settle();
    const stormy = [...document.querySelectorAll<HTMLElement>('.leg')].find(leg =>
      leg.querySelector('[data-verdict=no]')
    )!;
    await go(stormy.dataset['act']!);
    const { stretch } = wingNow()!;
    expect(stretch.verdict).toBe('no');
    expect(textOf('.values')).toContain(wayReason(stretch));
  });
});
