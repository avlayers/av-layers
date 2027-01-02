/** The wing on a route: where it is, what the app shows for its place and time, and how it moves. */
import { describe, expect, it } from 'vitest';
import { valueOf } from '@av/feed';
import { distance, kmh, passingAt, wayReason, xy, type Pos } from '@av/pilot';
import { climbAt } from '@av/air';
import { assessNow, clockNow, format, hourOf, S } from '@av/state/testing';
import { readLink, writeLink } from '@av/state/link';
import { rows, type Row } from '../src/board/rows.ts';
import { drawnColours } from '../src/map/colours.ts';
import { mapStage } from '../src/map/stage.ts';
import { mapHour } from '../src/map/tools.ts';
import { landsAt, routeNow, wingNow } from '../src/route/flight.ts';
import { metresUnder } from '../src/route/profile.ts';
import { waveThrough } from '../src/route/wave/cut.ts';
import { textNow } from '../src/share/text/index.ts';
import {
  changed,
  eachHour,
  find,
  findAll,
  fullFeed,
  go,
  has,
  namesOf,
  NOON,
  open,
  pass,
  press,
  root,
  setLine,
  settle,
  textOf,
  use,
  withHours
} from './app.ts';
import { faults } from './faults.ts';
import { finger } from './hand.ts';
import { calm, calmWeek, fly, STORM } from './weather.ts';

describe('the wing', () => {
  const line = (): readonly Pos[] => S.route.points;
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
  it('has the verdict of the air at its height in the forecast there and in its link, not that of a launch', async () => {
    const { metres } = await fly({ from: 90, speed: 20 });
    expect(routeNow()!.stalledAt).not.toBeNull();
    await go('route-ground');
    expect(routeNow()!.stalledAt).toBeNull();
    const verdicts = [];
    for (const share of [0.3, 0.7]) {
      await go(`route-at:${share * metres}`);
      const { at, z } = wingNow()!;
      await go('route-here');
      const { call } = assessNow(S.site!);
      expect(S.site!.aloft).toBe(z);
      expect(readLink(writeLink(S, clockNow())).aloft).toBe(Math.round(z!));
      expect((await textNow())!).toContain(format().height(z!));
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
  /** A line below the airspace of Innsbruck. */
  const BELOW_AIRSPACE = setLine(xy(47.333, 11.1024), xy(47.1451, 11.3078));
  it('goes to every kind of warning, the one of the verdict first', async () => {
    use(calmWeek({ gust: kmh(37) }));
    await open('route', BELOW_AIRSPACE);
    const { worst } = routeNow()!;
    expect(namesOf('.values button')).toEqual([
      expect.stringContaining(`${wayReason(worst!)}, `),
      expect.stringMatching(/^Gusts over limit, \d\d:\d\d, \d/)
    ]);
    findAll('.values button .sign')[1]!.click();
    await settle();
    expect([worst!.reason, wingNow()!.stretch.reason]).toEqual(['airspace', 'gust']);
  });
  it('is as high as it gets in the airspace that the route is warned of', async () => {
    use(calmWeek());
    await open('route', BELOW_AIRSPACE);
    const { worst } = routeNow()!;
    await go(find('.values button').dataset['act']!);
    const { stretch, z } = wingNow()!;
    expect([worst!.reason, stretch.metres]).toEqual(['airspace', worst!.metres]);
    const heights = [0.1, 0.5, 0.9].map(share => passingAt(routeNow()!, stretch.metres + share * stretch.length).z!);
    expect(z).toBeGreaterThanOrEqual(Math.max(...heights));
    expect(find('.values em').dataset['verdict']).toBe('care');
    expect(faults(root)).toEqual([]);
  });
  it('moves with the arrow keys, and along the line on the map', async () => {
    await fly();
    const { metres } = routeNow()!;
    const keep = (): number => Math.round((S.route.along! / metres) * 40) / 40;
    S.route.along = metres / 2;
    await settle();
    const slider = find('.route-side [role=slider]');
    slider.focus();
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await settle();
    expect([keep(), slider.getAttribute('aria-valuetext')]).toEqual([0.525, expect.stringMatching(/ km, \d\d:\d\d$/)]);
    const stage = mapStage()!;
    const [x, y] = stage.at(...line()[1]!);
    finger(wingMark()).down(100, 100).to(120, 120).to(x, y).up();
    await settle();
    expect(S.route.along! / distance(line()[0]!, line()[1]!)).toBeCloseTo(1, 1);
    expect(S.route.points).toHaveLength(3);
  });
  it('leaves the wing where it was when 3D covered the flat map', async () => {
    await fly();
    await go('route-at:2000');
    const hand = finger(wingMark()).down(100, 100);
    await press('3');
    expect(S.relief).toBe('open');
    hand.to(...mapStage()!.at(...line()[1]!)).up();
    await settle();
    expect(S.route.along).toBe(2000);
  });
  it('flies from its place to the landing, and from the start the next time', async () => {
    await fly();
    S.hasNoMotion = false;
    const { metres } = routeNow()!;
    S.route.along = metres / 2;
    await go('play');
    expect([S.play, S.route.along > metres / 2, S.t]).toEqual([true, true, NOON]);
    await pass(14_000, 200);
    expect([S.play, S.route.along, S.t]).toEqual([false, metres, NOON]);
    expect(textOf('[data-id=wing] span')).toBe(format().clock(hourOf(landsAt(routeNow()!)!)));
    await go('play');
    expect([S.play, S.route.along < metres / 10]).toEqual([true, true]);
    finger(profile()).down(100, 560).to(140, 562).to(middle, 562).up();
    await settle();
    expect([S.play, S.route.along / metres]).toEqual([false, expect.closeTo(0.5, 2)]);
  });
  it('takes the map and the list with it: they have the hour at its place', async () => {
    await open('route', 'route-load:rofan');
    await go('layer:top');
    expect(drawnColours()!.at).toBe(NOON);
    S.route.along = routeNow()!.metres;
    await settle();
    const hour = Math.floor(wingNow()!.t);
    expect(hour).toBeGreaterThan(NOON);
    expect(drawnColours()!.at).toBeCloseTo(wingNow()!.t, 1);
    const [{ spot, assessment }] = rows(false).shown as [Row];
    expect(assessment).toEqual(assessNow(spot, hour));
  });
  it('gives its hour to the cut through the wave', async () => {
    /* the wind turns by 10 degrees in every hour */
    const windAt = (t: number): number => (t % 24) * 10;
    const turning = eachHour((hour, t) => calm(hour, { from: windAt(t), speed: 40 }));
    use(changed({ cut: (...how) => fullFeed.cut(...how) }, turning));
    await open('route', 'route-load:stubai');
    S.route.overGround = true;
    await go('route-at:20000');
    expect(mapHour()).toBeGreaterThan(NOON);
    expect(valueOf(waveThrough(line()[0]!))!.from).toBeCloseTo(windAt(mapHour()), 0);
  });
  it('gives its hour to the map behind a page, and to a launch that is found by name', async () => {
    await open('route', 'route-load:stubai', 'route-at:20000');
    const hour = mapHour();
    expect(hour).toBeGreaterThan(NOON);
    await go('show:search');
    expect(mapHour()).toBe(hour);
    await go('open:elfer');
    expect(S.t).toBe(hour);
  });
  it('has the forecast at its own place, however small the map is', async () => {
    await open('route', 'route-load:stubai');
    S.map.k = 0.4;
    /* 1.2 km from the launch where it starts */
    await go('route-at:1200');
    const { at } = wingNow()!;
    await go('route-here');
    expect(distance(S.site!.at, at)).toBeLessThan(1);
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
