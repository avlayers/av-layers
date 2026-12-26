/** The 3D view: how it opens and closes, what it shares with the flat map, and flights along a route. */
import { describe, expect, it } from 'vitest';
import { blank, LOADING, ready } from '@av/feed';
import { distance, xy, type Pos } from '@av/pilot';
import { shownT } from '../src/core/clockwork.ts';
import { S } from '../src/core/state.ts';
import { isInView, isMapCovered, viewScale } from '../src/core/view.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { launchNear, spotById } from '../src/places/known.ts';
import { openView } from '../src/relief/open.ts';
import { routeNow } from '../src/route/flight.ts';
import { changed, feed, find, findAll, go, has, open, pass, press, said, settle, use } from './app.ts';
import { finger } from './hand.ts';

const INNSBRUCK = xy(47.26, 11.39);
const middle = (): Pos => [S.map.x, S.map.y];
const compass = (): number => Number(/rotate\((-?\d+)/.exec(find('[data-act=north] g').getAttribute('transform')!)![1]);
/** The flat map follows once the camera rests. */
const rest = (): Promise<void> => pass(200);
/** Frames of a slow phone, ms, because every one draws the whole picture. */
const SLOW = 100;
/** The view, with animations from then on. */
async function openMoving(...acts: readonly string[]): Promise<void> {
  await open(...acts, 'relief');
  S.still = false;
}

describe('opens and closes', () => {
  it('by its button, and by the back key before the pane', async () => {
    for (const closes of ['relief', 'back']) {
      await open('open:elfer', 'relief');
      expect([S.relief, isMapCovered(), mapStage()!.marks.inert]).toEqual(['open', true, true]);
      await go(closes);
      expect([S.relief, S.pane, isMapCovered(), mapStage()!.marks.inert]).toEqual([null, 'launch', false, false]);
    }
  });
  it('is not stopped by a finger while it closes', async () => {
    await openMoving('open:elfer');
    await go('relief');
    finger(find('.relief')).down(195, 300).to(230, 300).up();
    expect(S.relief).toBe('closing');
    await pass(1200, SLOW);
    expect(S.relief).toBeNull();
  });
  it('leaves touches to the map until there is a picture, and reports a failure', async () => {
    use(changed({ relief: () => LOADING }));
    await open('open:elfer', 'relief');
    expect([S.relief, find('.relief').dataset['live'], find('.relief').dataset['waits']]).toEqual([
      'open',
      undefined,
      ''
    ]);
    use(changed({ relief: () => blank('failed') }));
    await settle();
    expect([S.relief, said.map(({ done }) => done)]).toEqual([null, [false]]);
  });
  it('adds terrain that loads later', async () => {
    const pins = (): string =>
      findAll('.relief .mark-pin')
        .map(pin => pin.getAttribute('style'))
        .join();
    use(changed({ relief: () => ready({ at: () => 1500 }) }));
    await open('relief');
    const flat = pins();
    use(feed);
    await rest();
    expect([flat === '', pins() === flat]).toEqual([false, false]);
  });
  it('for a pane that draws on the flat map', async () => {
    for (const [pane, act] of [
      ['open:elfer', 'zone:'],
      ['route', 'route-draw']
    ] as const) {
      await open(pane, 'relief');
      expect(isMapCovered()).toBe(true);
      await go(act);
      expect([S.relief, isMapCovered()], act).toEqual([null, false]);
    }
  });
});

describe('the camera', () => {
  it('turns the compass, and takes the flat map with it', async () => {
    await open('relief');
    find('.relief').getBoundingClientRect = () => new DOMRect(0, 0, 390, 500);
    const [north, before] = [compass(), middle()];
    finger(find('.relief')).down(100, 300).to(200, 300).up();
    await settle();
    expect(compass() - north).toBeCloseTo((-100 * 0.006 * 180) / Math.PI, -1);
    await go('relief-step:0,400');
    await rest();
    expect(distance(middle(), before)).toBeGreaterThan(1000);
  });
  it('is moved by the keys of the map', async () => {
    await open('relief');
    /** Distance of each launch from the middle of the picture, px. */
    const asides = (): ReadonlyMap<string | null, number> =>
      new Map(
        findAll('.relief .mark-pin').map(pin => [
          pin.getAttribute('aria-label'),
          Math.abs(Number.parseFloat(pin.style.getPropertyValue('--x')) - 195)
        ])
      );
    const [far, north, { k }] = [asides(), compass(), { ...S.map }];
    await press('+');
    const nearer = [...asides()].filter(([name]) => (far.get(name) ?? 0) > 20);
    expect(nearer.length).toBeGreaterThan(0);
    expect([nearer.every(([name, aside]) => aside > far.get(name)!), S.map.k]).toEqual([true, k]);
    await press('ArrowRight', { shiftKey: true });
    expect(compass()).not.toBe(north);
  });
  it('goes to my position and to a town, and the map is there when it closes', async () => {
    for (const act of ['near', 'go-town:47.26,11.39,Innsbruck']) {
      await open('open:elfer', 'relief');
      S.me = { at: INNSBRUCK, ms: Date.now() };
      await go(act);
      expect(S.relief).toBe('open');
      await go('relief');
      expect(distance(middle(), INNSBRUCK), act).toBeLessThan(200);
    }
  });
});

describe('has', () => {
  it('the marks of the flat map', async () => {
    const PLANS = [
      [
        ['route', 'route-load:stubai'],
        ['turn', 'note']
      ],
      [['open:elfer', 'glide', 'tap:195912,129480'], ['goal']],
      [[`here:${INNSBRUCK.join()}`], ['place']]
    ] as const;
    for (const [acts, kinds] of PLANS) {
      const marks = (under: string): readonly (string | null)[] =>
        findAll(`${under} .mark-pin`)
          .filter(({ dataset }) => kinds.some(kind => kind === dataset['kind']))
          .map(pin => pin.getAttribute('aria-label'));
      await open(...acts);
      const flat = marks('.map');
      await go('relief');
      expect(marks('.relief').length).toBeGreaterThan(0);
      expect(flat).toEqual(expect.arrayContaining([...marks('.relief')]));
    }
  });
  it('the launches of the whole land unless they are off, and a tap beside one opens it', async () => {
    await open('relief');
    const pins = findAll('.relief [data-act^="pin:"]');
    expect(new Set(pins.map(({ dataset }) => dataset['form']))).toEqual(new Set([undefined, 'dot']));
    for (const { dataset } of pins) expect(isInView(spotById(dataset['act']!.slice(4))!.at)).toBe(true);
    const { at, id } = spotById('elfer')!;
    const beside = (px: number): Pos => [at[0] + px / viewScale(), at[1]];
    expect([launchNear(beside(15))?.id, launchNear(beside(60))?.id]).toEqual([id, undefined]);
    await go('over:launches');
    expect(findAll('.relief [data-act^="pin:"]')).toEqual([]);
  });
  it('a way back to the open launch', async () => {
    const button = '[data-act="open:elfer"]';
    await open('open:elfer', 'relief');
    expect(has(button)).toBe(false);
    await go(...Array<string>(6).fill('relief-step:0,500'));
    await rest();
    expect(has(button)).toBe(true);
    await go('open:elfer');
    await rest();
    expect([distance(middle(), spotById('elfer')!.at) < 200, S.relief, has(button)]).toEqual([true, 'open', false]);
  });
  it('the view from launch with its wind, until it moves to my position', async () => {
    await open('open:elfer', 'relief', 'stand', 'layers');
    expect([openView().kind, has('.relief [data-kind=launch]')]).toEqual(['launch', true]);
    const { at } = spotById('elfer')!;
    S.me = { at: [at[0] + 20, at[1]], ms: Date.now() };
    await go('close', 'near');
    expect([S.fromLaunch, S.relief, has('.relief [data-kind=me]')]).toEqual([false, 'open', true]);
  });
  it('no switches without an effect', async () => {
    const isOff = (act: string): boolean => find(`.layers [data-act="${act}"]`).hasAttribute('disabled');
    const [FLAT, BOTH] = [
      ['over:meeting', 'over:pressure', 'drawn:barb', 'drawn:numbers'],
      ['over:launches', 'over:rain', 'over:cloud', 'over:airspace', 'over:wind']
    ];
    await open('layers', 'over:wind');
    expect([...FLAT, ...BOTH].some(isOff)).toBe(false);
    await go('relief');
    expect([FLAT.every(isOff), BOTH.some(isOff)]).toEqual([true, false]);
  });
});

describe('a flight along a route', () => {
  it('goes from launch to landing with the time at each place', async () => {
    await open('route', 'route-load:stubai');
    const { path, points } = openView();
    const { times } = routeNow()!;
    expect([path[0], path.at(-1)]).toMatchObject([
      { at: points[0], t: times[0] },
      { at: points.at(-1), t: times.at(-1) }
    ]);
    const along = path.map(({ t }) => t);
    expect(along).toEqual(along.toSorted((a, b) => a - b));
  });
  it('moves the time, and ends at the start time by a tap, its button, or when the route or the view closes', async () => {
    for (const ends of [() => finger(find('.relief')).down(195, 300).up(), 'ride', 'close', 'route-draw']) {
      await openMoving('route', 'route-load:stubai');
      const { t } = S;
      await go('ride');
      await pass(300, SLOW);
      expect([shownT() > t, S.t], String(ends)).toEqual([true, t]);
      if (typeof ends === 'string') await go(ends);
      else ends();
      await pass(400, SLOW);
      expect([shownT(), S.t], String(ends)).toEqual([t, t]);
    }
  });
});
