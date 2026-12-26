// @vitest-environment happy-dom
/** The 3D view as the view of the app: what it takes from the flat map, and what follows it. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { World } from '@av/map/relief';
import { distance, xy, type Pos } from '@av/pilot';
import { shownT } from '../src/core/clockwork.ts';
import { S } from '../src/core/state.ts';
import { isInView, isMapCovered, isMapMoving, viewScale } from '../src/core/view.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { createColours } from '../src/map/colours.ts';
import { launchNear, spotById } from '../src/places/known.ts';
import { subjectNow } from '../src/relief/aim.ts';
import { areaOf } from '../src/relief/ground.ts';
import { reliefView } from '../src/relief/host.tsx';
import { landUnder } from '../src/relief/land.ts';
import { openView } from '../src/relief/open.ts';
import { sceneNow } from '../src/relief/scene.ts';
import { routeNow } from '../src/route/flight.ts';
import { finger } from './hand.ts';
import { eventually, openPhone, quietly } from './phone.ts';
import { inkOn } from './pens.ts';

quietly();
const phone = await openPhone();
const { root } = phone;
const find = (selector: string): HTMLElement | null => root.querySelector<HTMLElement>(selector);
/** Opens the 3D view without the flights of the camera. */
async function open(...acts: readonly string[]): Promise<void> {
  await phone.walk([...acts]);
  S.still = true;
  await phone.go('relief');
  expect(isMapCovered()).toBe(true);
}
/** The flat map follows once the camera rests. */
const rest = async (): Promise<void> => {
  await new Promise(done => setTimeout(done, 200));
  await phone.settle();
};
const middle = (): Pos => [S.map.x, S.map.y];
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the flat map below it', () => {
  it('moves to the place that the camera looks at, for everything that starts there', async () => {
    await open();
    const before = middle();
    const moving = phone.go('relief-step:0,400');
    expect(middle()).toEqual(before);
    await moving;
    await rest();
    expect(distance(middle(), before)).toBeGreaterThan(1000);
    const [x, y] = middle();
    const scale = viewScale();
    await phone.go('glide');
    const [start] = openView().points;
    /* there, or at the launch beside it */
    expect(Math.hypot(start![0] - x, start![1] - y) * scale).toBeLessThan(150);
  });
  it('is free again when a pane draws on it', async () => {
    await open();
    await phone.go('relief-step:0,400');
    await rest();
    const there = middle();
    await phone.go('frame');
    expect([S.relief, isMapCovered(), mapStage()!.marks.inert]).toEqual([null, false, false]);
    expect(middle()).toEqual(there);
  });
  it('is at rest in the next view, also if this one closes while its camera moves', async () => {
    await open();
    await phone.go('relief-step:0,400');
    expect(isMapMoving()).toBe(true);
    await phone.go('frame');
    await phone.go('close', 'relief');
    await rest();
    expect([isMapCovered(), isMapMoving()]).toEqual([true, false]);
  });
  it('is free again for drawing a route', async () => {
    await open('route', 'route-load:stubai');
    await phone.go('route-draw');
    expect([S.route.drawing, S.relief]).toEqual([true, null]);
  });
});
it('has no scale, because it differs from place to place', async () => {
  await phone.walk([]);
  expect(find('.credit .scale')).not.toBeNull();
  await open();
  expect(find('.credit .scale')).toBeNull();
});
it('has dark texts by day and light ones at night, also for the sources', async () => {
  const looks = (): readonly unknown[] =>
    ['.relief .map-marks', '.credit'].map(selector => find(selector)!.dataset['look']);
  await open('open:elfer');
  expect(looks()).toEqual(['light', 'light']);
  S.t = 22;
  await phone.settle();
  expect(looks()).toEqual(['dark', 'dark']);
  S.t = 13;
  S.theme = 'slate';
  await phone.settle();
  expect(looks()).toEqual(['dark', 'dark']);
});

describe('launches', () => {
  const pins = (): readonly HTMLElement[] => [...root.querySelectorAll<HTMLElement>('.relief [data-act^="pin:"]')];
  it('have a mark on the whole land, a small one far away', async () => {
    await open();
    const forms = new Set(pins().map(pin => pin.dataset['form']));
    expect(forms).toEqual(new Set([undefined, 'dot']));
    for (const pin of pins()) expect(isInView(spotById(pin.dataset['act']!.slice(4))!.at)).toBe(true);
  });
  it('disappear with their switch', async () => {
    await open('over:launches');
    expect([pins().length, find('.relief [data-kind=cap]')]).toEqual([0, null]);
  });
  it('are opened by a tap beside them as far as on the screen', async () => {
    await open('open:elfer');
    const { at, id } = spotById('elfer')!;
    expect(viewScale()).not.toBeCloseTo(S.map.k, 1);
    const beside = (px: number): Pos => [at[0] + px / viewScale(), at[1]];
    expect([launchNear(beside(15))?.id, launchNear(beside(60))?.id]).toEqual([id, undefined]);
  });
  it('are opened by a double tap on their mark, not closed again', async () => {
    await open();
    const [first] = pins();
    const { act } = first!.dataset;
    const tap = (): void =>
      finger(find(`.relief [data-act="${act}"]`)!)
        .down(200, 300)
        .up();
    await phone.settle();
    tap();
    tap();
    expect(S.pane).toBe('launch');
    await new Promise(done => setTimeout(done, 400));
    tap();
    expect(S.pane).toBeNull();
  });
  it('have a way back', async () => {
    await open('open:elfer');
    expect(find('[data-act="open:elfer"]')).toBeNull();
    for (let i = 0; i < 6; i++) await phone.go('relief-step:0,500');
    await rest();
    expect(find('[data-act="open:elfer"]')).not.toBeNull();
    await phone.go('open:elfer');
    await rest();
    expect(distance(middle(), spotById('elfer')!.at)).toBeLessThan(200);
    expect([S.relief, find('[data-act="open:elfer"]')]).toEqual(['open', null]);
  });
});
describe('the view from launch', () => {
  it('has its wind in the first picture', async () => {
    await open('open:elfer');
    await phone.go('stand');
    expect(find('.relief [data-kind=launch]')).not.toBeNull();
  });
  it('stays below a pane that is opened from the launch', async () => {
    await open('open:elfer');
    await phone.go('stand', 'layers');
    expect([S.fromLaunch, openView().kind]).toEqual([true, 'launch']);
    expect(find('.relief [data-kind=launch]')).not.toBeNull();
  });
  it('ends when the view moves to my position, which has a mark', async () => {
    await open('open:elfer');
    await phone.go('stand');
    const { at } = spotById('elfer')!;
    S.me = { at: [at[0] + 20, at[1]], ms: Date.now() };
    await phone.go('near');
    expect([S.fromLaunch, S.relief]).toEqual([false, 'open']);
    expect(find('.relief [data-kind=me]')).not.toBeNull();
  });
});
describe('switches', () => {
  const isOff = (act: string): boolean => find(`.layers [data-act="${act}"]`)!.hasAttribute('disabled');
  const NOT_IN_3D = ['over:meeting', 'over:pressure', 'drawn:barb', 'drawn:numbers'];
  it('without an effect are off', async () => {
    await phone.walk(['layers', 'over:wind']);
    expect(NOT_IN_3D.map(isOff)).toEqual(NOT_IN_3D.map(() => false));
    await open('layers', 'over:wind');
    expect(NOT_IN_3D.map(isOff)).toEqual(NOT_IN_3D.map(() => true));
    expect(['over:launches', 'over:rain', 'over:cloud', 'over:airspace', 'over:wind'].map(isOff)).toEqual(
      Array(5).fill(false)
    );
  });
  it('for a flight along the line need movement', async () => {
    await phone.walk(['route', 'route-load:stubai', 'relief']);
    expect(find('[data-act=ride]')).not.toBeNull();
    S.still = true;
    await phone.settle();
    expect(find('[data-act=ride]')).toBeNull();
  });
});
describe('the focus', () => {
  it('stays on a mark while the time changes', async () => {
    await open('open:elfer');
    find('.relief [data-act="pin:elfer"]')!.focus();
    S.t = 15;
    await phone.settle();
    expect(document.activeElement).toBe(find('.relief [data-act="pin:elfer"]'));
  });
  it('goes from a mark to the button of the view when it closes', async () => {
    await open('open:elfer');
    find('.relief [data-act="pin:elfer"]')!.focus();
    await phone.go('back');
    expect(document.activeElement).toBe(find('[data-act=relief]'));
  });
});
describe('a route', () => {
  it('is another subject if one turnpoint is another', async () => {
    await phone.walk(['route', 'route-load:stubai']);
    const { id } = subjectNow();
    const [first, ...others] = S.route.points;
    S.route.points = [[first![0] + 5, first![1]], ...others];
    expect(subjectNow().id).not.toBe(id);
  });
  it('is flown from launch to landing with the time at each place', async () => {
    await phone.walk(['route', 'route-load:stubai']);
    const { path, points } = openView();
    const flight = routeNow()!;
    expect([path[0]!.at, path.at(-1)!.at]).toEqual([points[0], points.at(-1)]);
    expect([path[0]!.t, path.at(-1)!.t]).toEqual([flight.times[0], flight.times.at(-1)]);
    const times = path.map(({ t }) => t);
    expect(times).toEqual(times.toSorted((a, b) => a - b));
  });
  it('is not flown on when a command closes the view', async () => {
    for (const act of ['route-draw', 'frame']) {
      await phone.walk(['route', 'route-load:stubai', 'relief']);
      await eventually(() => {
        expect(isMapCovered()).toBe(true);
      });
      const { t } = S;
      await phone.go('ride');
      await eventually(() => {
        expect(shownT()).toBeGreaterThan(t);
      });
      await phone.go(act);
      expect([S.relief, shownT(), reliefView()!.flightPosition], act).toEqual([null, S.t, null]);
    }
  });
});

const AT = xy(47.26, 11.39);
const plain = { at: () => 1000 };
describe('the ground', () => {
  const world = new World(AT, plain, plain);
  const nothing = (): void => {};
  it('has the colours of the layer up to the horizon', async () => {
    await phone.walk(['layer:speed']);
    const area = areaOf(world, 'wide');
    const drawn = createColours()('speed', { area, needed: area.box, sampled: area.box, redraw: nothing })!;
    const [west, north, east, south] = area.box;
    expect([drawn.x <= west, drawn.y <= north]).toEqual([true, true]);
    expect([drawn.x + drawn.w >= east, drawn.y + drawn.h >= south]).toEqual([true, true]);
  });
  it('is hatched where its height is not known', async () => {
    await phone.walk([]);
    /* the land of the live map has no picture */
    vi.spyOn(mapStage()!, 'land', 'get').mockReturnValue(null);
    const strokes = (at: (x: number) => number | null): number => {
      const some = new World(AT, { at }, { at });
      return inkOn(landUnder(some, some.box(360), 64)).filter(({ kind }) => kind === 'stroke').length;
    };
    expect([strokes(() => 1000), strokes(x => (x < AT[0] ? 1000 : null))]).toEqual([0, 1]);
  });
  it('is painted once a day, its colours every hour', async () => {
    await phone.walk(['layer:speed']);
    const view = { isCovered: false, redraw: nothing, drawLabels: nothing };
    const [now, later] = [13, 14].map(t => {
      S.t = t;
      return sceneNow(world, view);
    });
    expect(later!.look).toEqual(now!.look);
    expect(later!.tint.key).not.toEqual(now!.tint.key);
  });
});
