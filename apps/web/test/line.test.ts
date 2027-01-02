/** The line of a route: drawing it, changing it, and undo. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { blank, type Feed } from '@av/feed';
import { HOLD_MS } from '@av/map';
import { encodePoints, step, type Pos } from '@av/pilot';
import { cancelRouteDrag, S } from '@av/state/testing';
import { nameAround } from '../src/map/near.ts';
import { pull } from '../src/route/commands.ts';
import {
  changed,
  DESKTOP,
  find,
  go,
  nameOf,
  open,
  pass,
  press,
  resize,
  said,
  setLine,
  settle,
  tap,
  textOf,
  textsOf,
  use
} from './app.ts';
import { finger, pointer } from './hand.ts';
import { calmWeek } from './weather.ts';

const line = (): readonly Pos[] => S.route.points;
describe('the line', () => {
  const [A, B, C]: readonly [Pos, Pos, Pos] = [
    [195_900, 128_900],
    [195_960, 128_840],
    [196_040, 128_930]
  ];
  const DRAWN = ['route', ...[A, B, C].map(at => `tap:${at.join()}`)];
  const mark = (id: string): HTMLElement => find(`[data-id="${id}"]`);
  /* the weather on the way does not matter here */
  beforeEach(() => use(changed({ along: () => blank('outside') })));
  it('can undo every change, one at a time, and stores no step without a change', async () => {
    await open(...DRAWN);
    expect(line()).toEqual([A, B, C]);
    await go('route-loop', 'route-loop', 'route-turn', 'route-bend:0');
    expect(line()).toHaveLength(5);
    /* redo in other apps */
    await press('z', { metaKey: true, shiftKey: true });
    expect(line()).toHaveLength(5);
    const kept = S.routes.length;
    await go('route-clear', 'route-load:stubai', 'route-forget:stubai');
    expect(S.routes).toHaveLength(kept - 1);
    await go('route-undo');
    expect(S.routes).toHaveLength(kept);
    await go(...Array<string>(5).fill('route-undo'));
    expect(line()).toEqual([A, B, C]);
    await go(...Array<string>(4).fill('route-undo'));
    expect(line()).toEqual([]);
  });

  it('undoes a saved deletion in place without rewinding later flight edits', async () => {
    await open('route', setLine(A, B), 'route-keep', 'route-load:stubai');
    const saved = S.routes;
    await tap('[data-act="route-forget:stubai"]');
    await tap('[data-act="route-speed:1"]');
    await tap('[data-act="route-ground"]');
    await go('route-pick:1', 'later:1');
    const { speed, overGround, selected } = S.route;
    const departure = S.t;
    await tap('[role=status] [data-act=route-undo]');
    expect(S.routes).toEqual(saved);
    expect(S.route).toMatchObject({ speed, overGround, selected });
    expect(S.t).toBe(departure);
  });
  it.each(['id', 'line'])('keeps a concurrent restoration by %s', async collision => {
    await open('route', 'route-load:stubai');
    const route = S.routes.find(r => r.id === 'stubai')!;
    await go('route-forget:stubai');
    const saved = [
      { ...route, name: 'Newer', ...(collision === 'line' ? { id: 'new' } : { points: [A, B] }) },
      ...S.routes
    ];
    S.routes = saved;
    await go('route-undo');
    expect(S.routes).toEqual(saved);
  });
  it.each(['opening Share', 'closing Layers', 'toggling Layers twice'])(
    'drops a map tap after %s before the double-tap timeout',
    async action => {
      await open('route', 'route-load:stubai');
      const { points } = S.route;
      if (action === 'closing Layers') await go('layers');
      finger(find('[data-map]')).down(80, 300).up();
      if (action === 'opening Share') await tap('[data-act="show:share"]');
      else {
        if (action === 'toggling Layers twice') await press('l');
        await press('Escape');
      }
      await pass(400);
      expect([S.full, S.isPicking]).toEqual([action === 'opening Share' ? 'share' : null, false]);
      expect(S.route.points).toBe(points);
    }
  );
  it('adds two quick taps at different turnpoints on the same map', async () => {
    await open('route', 'route-load:stubai');
    const map = find('[data-map]');
    finger(map).down(80, 300).up();
    await pass(100);
    finger(map).down(180, 300).up();
    await pass(400);
    expect(line()).toHaveLength(6);
  });
  it.each([80, 300])('discards a pending tap during a %i ms turnpoint drag', async held => {
    await open('route', 'route-load:stubai');
    const { points } = S.route;
    finger(find('[data-map]')).down(80, 300).up();
    await pass(80);
    const hand = finger(mark('turn-1')).down(100, 100).to(160, 150);
    await pass(held);
    expect(S.route.beforeDrag?.points).toBe(points);
    hand.to(190, 170).up();
    await pass(400);
    expect(line()).toHaveLength(points.length);
    expect(line()[1]).not.toEqual(points[1]);
    await go('route-undo');
    expect(line()).toEqual(points);
  });
  it('guards the hidden route against drag and Undo while Layers covers it', async () => {
    await open('route', 'route-load:stubai', 'layers');
    const { points, history } = S.route;
    expect(history.length).toBeGreaterThan(0);
    finger(mark('turn-1')).down(100, 100).to(160, 150).up();
    await settle();
    expect(S.route.points).toBe(points);
    await press('z', { ctrlKey: true });
    expect(S.route.points).toBe(points);
    expect(S.isPicking).toBe(true);
  });
  describe.each(['Layers', '3D'])('when %s covers the map', cover => {
    it.each(['held', 'dragged', 'held until return'])('interrupts a turnpoint press (%s)', async phase => {
      await open('route', 'route-load:stubai');
      const { points, history } = S.route;
      const hand = finger(mark('turn-1')).down(120, 100);
      if (phase === 'dragged') {
        hand.to(160, 150);
        await settle();
        expect(line()).not.toEqual(points);
      }
      const key = cover === '3D' ? '3' : 'l';
      await press(key);
      expect(cover === '3D' ? S.relief : S.isPicking).toBeTruthy();
      expect(S.route.beforeDrag).toBeNull();
      if (phase === 'held until return') await press(key);
      hand.to(180, 140).up();
      await settle();
      expect(S.route).toMatchObject({ points, history, beforeDrag: null });
    });
  });
  it('discards an interrupted edit before Back clears the selected turn', async () => {
    use(calmWeek());
    await open('route', 'route-load:stubai', 'route-pick:1');
    const { points, history } = S.route;
    const hand = finger(mark('turn-1')).down(100, 100).to(160, 150);
    await settle();
    expect(line()).not.toEqual(points);
    await go('back');
    hand.to(182, 164).up();
    await settle();
    expect(S.pane).toBe('route');
    expect(S.route).toMatchObject({ points, history, beforeDrag: null, selected: null });
  });
  it.each(['pointercancel', 'lostpointercapture', 'back', 'pointerup'])(
    'ends a turnpoint edit once on %s',
    async end => {
      use(calmWeek());
      await open('route', 'route-page:xc', 'xc-controlled', 'route-xc:fai');
      const { points, history, controlled, scheduledRun } = S.route;
      expect(controlled).toBe('include');
      expect(scheduledRun).toBeTruthy();
      const map = find('[data-map]');
      finger(mark('turn-1')).down(100, 100).to(160, 150);
      await settle();
      expect(line()).not.toEqual(points);
      if (end === 'back') await go('back');
      else pointer(map, end, 160, 150);
      pointer(map, 'lostpointercapture', 160, 150);
      pointer(map, 'pointerup', 160, 150);
      await settle();
      if (end === 'pointerup') {
        expect(line()).not.toEqual(points);
        expect(S.route.history.length).toBe(history.length + 1);
        expect(S.route.scheduledRun).toBeNull();
        await go('route-undo');
      }
      expect(S.route).toMatchObject({ points, history, controlled, scheduledRun });
    }
  );
  it('has the name of a turnpoint that is held, until it is dragged', async () => {
    await open(...DRAWN);
    const hand = finger(mark('turn-1')).down(100, 200);
    await pass(1.2 * HOLD_MS);
    const tip = document.querySelector<HTMLElement>('.tip')!;
    const before = [tip.hidden, tip.textContent];
    hand.to(140, 200);
    expect([before, tip.hidden]).toEqual([[false, 'Turnpoint 1'], true]);
    hand.up();
  });
  it('has the name of the saved route with the same turnpoints, however it was opened', async () => {
    const title = (): string | undefined => textOf('.head h1');
    await open('route', 'route-load:stubai');
    const [{ points }, name] = [S.route, title()];
    await go('route-turn');
    expect(title()).not.toBe(name);
    await go(`?route=${encodePoints(points)}`);
    expect(title()).toBe(name);
  });
  it('grows with every tap on the map, also from the saved routes, except beside a page on a phone', async () => {
    const [first, second] = [A, B].map(at => `tap:${at.join()}`) as [string, string];
    await open('route', 'route-page:saved', first, second);
    expect([line(), S.page]).toEqual([[A, B], null]);
    const last = `tap:${C.join()}`;
    await go('route-page:legs', last);
    expect([line(), S.page]).toEqual([[A, B], null]);
    await resize(DESKTOP);
    await go('route-page:wave', last);
    expect([line(), S.page]).toEqual([[A, B, C], 'wave']);
  });
  it('has at most 30 turnpoints, and says so', async () => {
    const at = (i: number): Pos => [195_800 + (i % 6) * 40, 128_700 + Math.floor(i / 6) * 40];
    await open(setLine(...Array.from({ length: 30 }, (_, i) => at(i))));
    expect(said).toEqual([]);
    await go(`tap:${at(30).join()}`);
    expect([line().length, said]).toEqual([
      30,
      [expect.objectContaining({ icon: 'route', words: expect.stringMatching(/^At most 30/) })]
    ]);
  });
  it('starts at the exact position of a launch, by touch and with the keyboard', async () => {
    await open('open:elfer');
    const { at } = S.site!;
    const ways = [
      (pin: HTMLElement): void => finger(pin).down(3, 5).up(),
      (pin: HTMLElement): void => void pin.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    ];
    for (const pick of ways) {
      await open('route');
      pick(mark('elfer'));
      await settle();
      expect([S.pane, line()]).toEqual(['route', [at]]);
    }
  });
  it('follows a dragged turnpoint, and requests its forecast only at the end', async () => {
    const along = vi.fn<Feed['along']>(() => blank('outside'));
    use(changed({ along }));
    await open(...DRAWN);
    const requested = (): readonly string[] => [...new Set(along.mock.calls.map(([points]) => points.join(';')))];
    along.mockClear();
    const hand = finger(mark('turn-1')).down(100, 100).to(130, 140);
    await settle();
    hand.to(160, 150);
    await settle();
    expect(requested()).toEqual([[A, B, C].join(';')]);
    hand.up();
    await settle();
    expect([line()[0], line()[1]!.join() === B.join(), line()[2]]).toEqual([A, false, C]);
    expect(requested().at(-1)).toBe(line().join(';'));
    await go('route-undo');
    expect(line()).toEqual([A, B, C]);
  });
  it('ignores route-undo while dragging a turnpoint and guards pull with empty history', async () => {
    await open(...DRAWN);
    const hand = finger(mark('turn-1')).down(100, 100).to(130, 140);
    await settle();
    expect(S.route.beforeDrag !== null).toBe(true);
    const historyDepth = S.route.history.length;
    await go('route-undo');
    expect([S.route.beforeDrag !== null, S.route.history.length]).toEqual([true, historyDepth]);
    hand.to(160, 150).up();
    await settle();
    expect(S.route.beforeDrag !== null).toBe(false);
    await go('route-undo');
    expect(line()).toEqual([A, B, C]);

    /* pull does not throw if history is empty */
    S.route.history = [];
    expect(() => pull([A, C])).not.toThrow();
    expect(line()).toEqual([A, C]);
    cancelRouteDrag();
    expect(line()).toEqual([A, B, C]);
  });
  it('is drawn by hand, and a tap ends drawing', async () => {
    await open('route', 'route-draw');
    finger(find('[data-map]')).down(60, 200).to(90, 200).to(200, 200).to(200, 300).to(202, 400).up();
    await settle();
    expect([line().length, S.route.drawing]).toEqual([3, false]);
    await go('route-draw');
    finger(find('[data-map]')).down(80, 420).up();
    /* it could still become a double tap */
    await pass(400);
    expect([line().length, S.route.drawing]).toEqual([4, false]);
  });
  it('is saved under the names of its start and of its end, or of its farthest turnpoint if it comes back', async () => {
    await open('open:elfer');
    const [x, y] = S.site!.at;
    const [far, near]: readonly Pos[] = [
      [x + 90, y + 90],
      [x + 40, y - 30]
    ];
    await go('route', setLine([x, y], far!), 'route-keep', setLine([x, y], near!, far!, [x, y]), 'route-keep');
    const [back, there] = S.routes;
    expect([there!.name, back!.name]).toEqual([`Elfer – ${nameAround(far!)}`, `${there!.name} and back`]);
    await go('route-load:stubai');
    expect(textsOf('.named > *')).toEqual(['Stubai and back', '24.6 km']);
  });
  it('is opened from the list, which stays open on a wide screen', async () => {
    const load = async (): Promise<unknown> => {
      await open('route', 'route-page:saved', 'route-load:stubai');
      return S.page;
    };
    const onPhone = await load();
    resize(DESKTOP);
    expect([onPhone, await load()]).toEqual([null, 'saved']);
  });
  it('is saved and removed with the same star, in its head and in the list', async () => {
    await open('route', setLine(A, B), 'route-page:saved');
    const kept = S.routes.length;
    /* the label says whether it is saved */
    for (const part of ['.route-row[data-here]', '.head']) {
      const star = `${part} :is([data-act="route-keep"], [data-act^="route-forget:"])`;
      await tap(star);
      expect([nameOf(star)?.startsWith('Saved'), S.routes.length]).toEqual([true, kept + 1]);
      await tap(star);
      expect([nameOf(star), S.routes.length]).toEqual(['Save', kept]);
    }
  });
  it('shows one distance in the head of a 3 x 50 km closed FAI triangle', async () => {
    use(calmWeek());
    await open('open:elfer');
    const a = S.site!.at;
    const b = step(a, 0, 50_000);
    const c = step(b, 120, 50_000);
    await go('route', setLine(a, b, c, a));
    expect(textOf('.head h1')).toBe('150 km');
    expect(textOf('.head small')).toMatch(/\bFAI \d+ pt\b/);
    expect(textOf('.head small')).not.toMatch(/\bFAI \d+ km\b/);
  });
});
