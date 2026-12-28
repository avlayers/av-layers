/** The 3D view: how it opens and closes, what it shares with the flat map, and flights along a route. */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, ready } from '@av/feed';
import { World } from '@av/map/relief';
import { distance, kmh, xy, type Pos } from '@av/pilot';
import { drawn } from '@av/tokens';
import { representative } from '../src/core/bars.ts';
import { clockNow } from '../src/core/clock.ts';
import { act as run } from '../src/core/run.ts';
import { frame, watchSize } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { isInView, isMapCovered, viewScale } from '../src/core/view.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { cover, NOTHING } from '../src/parts/pane/cover.ts';
import { launchNear, spotById } from '../src/places/known.ts';
import { reliefView } from '../src/relief/host.tsx';
import { isInFlight, openView } from '../src/relief/open.ts';
import { tintOver } from '../src/relief/tint.ts';
import { routeNow } from '../src/route/flight.ts';
import { changed, feed, find, findAll, FROM, go, has, NOON, open, pass, press, said, settle, use } from './app.ts';
import { finger } from './hand.ts';
import { inkOn } from './pens.ts';
import { calmWeek } from './weather.ts';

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
  it('by its button, and by a step back once the panes that opened after it are closed', async () => {
    await open('open:elfer', 'relief');
    expect([S.relief, isMapCovered(), mapStage()!.marks.inert]).toEqual(['open', true, true]);
    await go('relief');
    expect([S.relief, S.pane, isMapCovered(), mapStage()!.marks.inert]).toEqual([null, 'launch', false, false]);
    await go('relief', 'back');
    expect([S.relief, S.pane]).toEqual([null, 'launch']);
    await open('relief', 'open:elfer', 'back');
    expect([S.relief, S.pane]).toEqual(['open', null]);
    await go('back');
    expect([S.relief, isMapCovered()]).toEqual([null, false]);
    /* the launch of before is closed, and another one opens */
    await open('open:elfer', 'relief', 'leave', 'open:seegrube', 'back');
    expect([S.relief, S.pane]).toEqual(['open', null]);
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
    expect([S.relief, said.length]).toEqual([null, 1]);
  });
  it('with the wide ground, and adds terrain that loads later', async () => {
    const pins = (): string =>
      findAll('.relief .mark-pin')
        .map(pin => pin.getAttribute('style'))
        .join();
    const isWide = (cell: number): boolean => cell > 200;
    use(changed({ relief: (_, cell) => (isWide(cell) ? ready({ at: () => 1500 }) : LOADING) }));
    await open('relief');
    const flat = pins();
    use(feed);
    await rest();
    expect([flat === '', pins() === flat]).toEqual([false, false]);
  });
  it('for a route that is drawn on the flat map, but not for the cut through the airspace', async () => {
    for (const [pane, act, isIn3d] of [
      ['open:elfer', 'zone:', true],
      ['route', 'route-draw', false]
    ] as const) {
      await open(pane, 'relief');
      expect(isMapCovered()).toBe(true);
      await go(act);
      expect([S.relief === 'open', isMapCovered()], act).toEqual([isIn3d, isIn3d]);
    }
  });
  /** Tracks RequestCache beginDraw / endDraw / relief-read semantics for endDraw lifecycle tests. */
  function trackDraws(relief: typeof feed.relief) {
    const state = { tick: 0, drawnAt: 0, completeAt: 0, groundReadAt: -Infinity, groundAborted: false, endDraws: 0 };
    const source = changed({
      beginDraw() {
        state.drawnAt = ++state.tick;
        feed.beginDraw();
      },
      endDraw() {
        state.endDraws++;
        state.completeAt = state.drawnAt;
        if (state.groundReadAt > 0 && state.groundReadAt < state.completeAt) state.groundAborted = true;
        feed.endDraw();
      },
      relief(box, cell) {
        state.groundReadAt = ++state.tick;
        return relief(box, cell);
      }
    });
    return { state, source };
  }
  it('completes draws while loading ground without aborting loadGround()', async () => {
    const { state, source } = trackDraws(() => LOADING);
    await open('open:elfer');
    use(source);
    await settle();
    Object.assign(state, { endDraws: 0, groundReadAt: -Infinity, groundAborted: false });
    run('relief');
    /* loadGround() ran synchronously inside enter() before the next beginDraw() */
    expect([S.relief, state.groundReadAt > state.drawnAt]).toEqual(['open', true]);
    /* Flat map painting directly before ReliefView draws must NOT call endDraw() or abort loadGround() */
    const endDrawsBeforeMap = state.endDraws;
    state.drawnAt = ++state.tick;
    mapStage()!.draw('all');
    expect([state.endDraws, state.groundAborted]).toEqual([endDrawsBeforeMap, false]);
    /* Once ReliefView draws while ground is still LOADING, prepareWorld() refreshes groundReadAt
       and afterDraw calls endDraw(), advancing completeAt to drawnAt without aborting loadGround() */
    await pass(120);
    expect([state.completeAt, state.endDraws > 0, state.groundAborted, state.groundReadAt >= state.completeAt]).toEqual(
      [state.drawnAt, true, false, true]
    );
  });
  it('delegates endDraw() to the flat map and skips ReliefView afterDraw() while closing', async () => {
    const { state, source } = trackDraws(feed.relief);
    await openMoving('open:elfer');
    use(source);
    await settle();
    await go('relief');
    expect(S.relief).toBe('closing');
    /* A ReliefView draw during the closing animation must NOT call endDraw() ahead of the flat map */
    state.endDraws = 0;
    reliefView()!.redraw();
    await pass(20);
    expect([S.relief, state.endDraws]).toEqual(['closing', 0]);
    /* Flat map paint owns endDraw() while S.relief === 'closing' */
    state.drawnAt = ++state.tick;
    mapStage()!.draw('all');
    expect([state.endDraws, state.completeAt]).toEqual([1, state.drawnAt]);
    await pass(1200, SLOW);
    expect(S.relief).toBeNull();
  });
  it('still completes draws after WebGL context loss while open', async () => {
    const { state, source } = trackDraws(feed.relief);
    await open('open:elfer', 'relief');
    use(source);
    await settle();
    const canvas = find<HTMLCanvasElement>('.relief canvas');
    try {
      canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      state.endDraws = 0;
      await settle();
      expect([S.relief, state.endDraws > 0, state.completeAt]).toEqual(['open', true, state.drawnAt]);
    } finally {
      canvas.dispatchEvent(new Event('webglcontextrestored'));
      await settle();
    }
  });
  it('unsubscribes its cover and resize listeners when closed', async () => {
    let measure: (() => void) | undefined;
    const RealResizeObserver = globalThis.ResizeObserver;
    const realViewport = window.visualViewport;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          measure = cb;
        }
        observe(): void {}
        disconnect(): void {}
      }
    );
    vi.stubGlobal('visualViewport', undefined);
    const probe = document.createElement('div');
    let size = { w: frame.w, h: frame.h };
    Object.defineProperties(probe, {
      clientWidth: { get: () => size.w },
      clientHeight: { get: () => size.h }
    });
    watchSize(probe);
    vi.stubGlobal('ResizeObserver', RealResizeObserver);
    vi.stubGlobal('visualViewport', realViewport);

    await open('relief');
    const redraw = vi.spyOn(reliefView()!, 'redraw');

    /* while mounted, cover and resize trigger redraw */
    cover({ ...NOTHING, below: 140 });
    expect(redraw).toHaveBeenCalledTimes(1);
    size = { w: 410, h: 860 };
    measure!();
    expect(redraw).toHaveBeenCalledTimes(2);

    /* after closing 3D, cover and resize no longer trigger redraw */
    await go('relief');
    redraw.mockClear();
    cover({ ...NOTHING, below: 200 });
    cover(NOTHING);
    size = { w: 390, h: 844 };
    measure!();
    expect(redraw).not.toHaveBeenCalled();

    /* reopening does not duplicate listeners either */
    await go('relief');
    redraw.mockClear();
    cover({ ...NOTHING, below: 140 });
    expect(redraw).toHaveBeenCalledTimes(1);
    await go('relief');
    cover(NOTHING);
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
  it('is as it was over the map when a pane closes', async () => {
    await open('relief');
    await go('relief-step:200,300');
    await rest();
    const [north, before] = [compass(), middle()];
    for (const opens of ['here:195912,129480', 'route']) {
      await go(opens);
      await rest();
      await go('leave');
      await rest();
      expect([compass(), distance(middle(), before) < 50], opens).toEqual([north, true]);
    }
  });
  it('has the launch that was open last, as the map', async () => {
    await open('open:elfer', 'relief', 'close');
    expect(representative()?.name).toBe('Elfer');
  });
  it('gives the map its section back, unless it has moved on', async () => {
    const section = { x: 195_800, y: 129_400, k: 1.4 };
    for (const [acts, stays] of [
      [['relief-step:200,0'], true],
      [['relief-step:0,400'], false]
    ] as const) {
      await open('open:elfer');
      Object.assign(S.map, section);
      await go('relief', ...acts);
      await rest();
      await go('relief');
      expect(S.map.x === section.x && S.map.y === section.y, acts.join()).toBe(stays);
    }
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
  it('the view from launch only with its launch', async () => {
    await open('open:elfer', 'relief', 'stand', 'glide');
    const seen = [S.fromLaunch];
    for (const act of ['back', 'relief', 'glide', 'back']) {
      await go(act);
      seen.push(S.fromLaunch);
    }
    /* back from the glide it is there again, but not after the 3D view was closed */
    expect(seen).toEqual([false, true, false, false, false]);
  });
  it('the winds in their colours: at launch with its gusts, and above it like in the air', async () => {
    use(calmWeek({ speed: 30, gust: kmh(60) }));
    await open('open:elfer', 'relief');
    const [atLaunch, ...above] = findAll('.relief [data-kind=wind]').map(({ dataset }) => dataset['verdict']);
    expect([atLaunch, new Set(above)]).toEqual(['no', new Set([undefined])]);
  });
  it('the colours of the layer with the reach of a glide', async () => {
    const level = { at: () => 1000 };
    const paint = (): readonly [covers: boolean, edges: number] => {
      const tint = tintOver(new World(spotById('elfer')!.at, level, level), () => {});
      const inks = inkOn(tint.paint('fine') as HTMLCanvasElement);
      return [!tint.multiplies, inks.filter(({ color }) => color === drawn.glide.edge.color).length];
    };
    await open('open:elfer', 'layer:climb', 'relief');
    expect(paint()).toEqual([false, 0]);
    await go('glide');
    expect(paint()).toEqual([false, 1]);
    await go('layer:call');
    expect(paint()).toEqual([true, 1]);
  });
  it('hatching on the mountains above the altitude of the wind, also on small ones', async () => {
    const [{ at }, level] = [spotById('elfer')!, { at: () => 1000 }];
    /* one sample of the colours is on it, two hours after noon */
    const [x, y] = at.map(own => Math.round(own / 8) * 8 + 4) as [number, number];
    const isOver = (px: number, py: number, ms: number): boolean =>
      ms > clockNow().ms(NOON + 1) && Math.max(Math.abs(px - x), Math.abs(py - y)) < 2.5;
    use(changed({ wind: (_, ms) => ready({ at: (px, py) => (isOver(px, py, ms) ? null : [5, 0]), from: FROM }) }));
    await open('layer:speed');
    const world = new World(at, level, level);
    const isHatchedAt = async (t: number): Promise<boolean> => {
      S.t = t;
      await settle();
      const picture = tintOver(world, () => {}).paint('fine') as HTMLCanvasElement;
      return inkOn(picture).some(({ color }) => color === drawn.noData.color);
    };
    expect([await isHatchedAt(NOON), await isHatchedAt(NOON + 2)]).toEqual([false, true]);
  });
  it('no switches without an effect', async () => {
    const isOff = (act: string): boolean => find(`.layers [data-act="${act}"]`).hasAttribute('disabled');
    const [FLAT, BOTH] = [
      ['over:meeting', 'over:pressure', 'drawn:marks', 'drawn:numbers'],
      ['over:launches', 'over:rain', 'over:cloud', 'over:airspace', 'over:wind']
    ];
    await open('layers', 'over:wind');
    expect([...FLAT, ...BOTH].some(isOff)).toBe(false);
    await go('relief');
    expect([FLAT.every(isOff), BOTH.some(isOff)]).toEqual([true, false]);
  });
});

it('reads nothing while only the wind moves', async () => {
  await openMoving('over:wind', 'over:rain');
  const field = vi.fn(feed.field);
  use(changed({ field }));
  await pass(3000, SLOW);
  expect(field).toHaveBeenCalled();
  field.mockClear();
  await pass(500, SLOW);
  expect(field).not.toHaveBeenCalled();
});
it('a tap on the land only closes the list of layers', async () => {
  await open('route', 'route-load:stubai', 'relief', 'layers');
  const { points } = S.route;
  find('.relief').getBoundingClientRect = () => new DOMRect(0, 0, 390, 500);
  finger(find('.relief')).down(200, 300).up();
  await pass(400);
  expect([S.pane, S.route.points]).toEqual(['route', points]);
});

describe('a flight along a route', () => {
  it('goes from launch to landing, in the colours of the line on the map', async () => {
    await open('route', 'route-load:stubai');
    const { path, points } = openView();
    const flown = routeNow()!;
    expect([path[0], path.at(-1)]).toMatchObject([
      { at: points[0], metres: 0 },
      { at: points.at(-1), metres: flown.metres }
    ]);
    const along = path.map(({ metres }) => metres);
    expect(along).toEqual(along.toSorted((a, b) => a - b));
    expect(path.slice(1, -1).map(({ verdict }) => verdict)).toEqual(flown.stretches.map(({ verdict }) => verdict));
  });
  it('plays with the wing in the picture, and ends by a tap or the button, with the wing where it is', async () => {
    for (const ends of [() => finger(find('.relief')).down(195, 300).up(), () => run('play')]) {
      await openMoving('route', 'route-load:stubai');
      await go('play');
      await pass(400, SLOW);
      const { along } = S.route;
      expect([along! > 0, S.t, isInFlight(openView())]).toEqual([true, NOON, true]);
      ends();
      await pass(400, SLOW);
      expect([S.route.along! >= along!, S.t, S.play, openView().wing !== null]).toEqual([true, NOON, false, true]);
    }
  });
  it('ends when the route closes', async () => {
    await openMoving('route', 'route-load:stubai', 'play');
    await go('close');
    await pass(400, SLOW);
    expect([S.play, S.relief]).toEqual([false, 'open']);
  });
});
