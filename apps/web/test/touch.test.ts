/** Taps, drags, second fingers and the mouse. */
import { describe, expect, it, vi } from 'vitest';
import { HOLD_MS } from '@av/map';
import { dayOf, define, defineLazy, hourOf, S, shownT, toast, watch, type CommandName } from '@av/state';
import { heightAt } from '@av/charts';
import { slider } from '../src/dom/touch.ts';
import { rests } from '../src/parts/pane/index.ts';
import { viewOf } from '../src/paint/view.ts';
import { fillScreen, finger, pointer } from './hand.ts';
import { DESKTOP, find, findAll, go, nameOf, NOON, open, pass, resize, root, settle, tap, textOf } from './app.ts';

fillScreen();
/** A second tap after this long is not the second one of a double tap, ms. */
const LATE_MS = 400;

describe('a chart', () => {
  const chart = (): HTMLElement => find('[data-section=meteogram] [data-slide^=chart]');
  it('selects an hour with a tap and a sideways drag, and moves the pane with a drag up', async () => {
    await open('open:elfer', 'page:meteogram');
    finger(chart()).down(330, 200).up();
    const tapped = hourOf(S.t);
    expect(tapped).toBeGreaterThan(NOON);
    finger(chart()).down(330, 200).to(200, 204).to(120, 204).up();
    expect(hourOf(S.t)).toBeLessThan(tapped);
    await settle();
    const low = rests().below;
    finger(chart()).down(200, 600).to(200, 580).to(200, 300).up();
    await settle();
    expect([S.tall, rests().below > low]).toEqual([true, true]);
  });
  it('has the values of the last touch above it, by height and hour', async () => {
    await open('open:elfer', 'page:windgram');
    const values = (): string => textOf('[data-section=windgram] .values > div')!;
    const height = (): number => Number(textOf('[data-section=windgram] .values b')!.replace(/\D/g, ''));
    const first = values();
    expect(height()).toBe(S.site!.alt);
    const hand = finger(find('[data-slide^=sky]')).down(200, 600).to(260, 596).to(320, 300);
    await settle();
    const during = values();
    hand.up();
    await settle();
    expect(during).not.toBe(first);
    expect([values(), height() > S.site!.alt, S.t > NOON]).toEqual([during, true, true]);
  });
  it('has the wind at launch, with its gusts, for a finger beside the launch', async () => {
    await open('open:elfer', 'page:windgram');
    const values = (): string => textOf('[data-section=windgram] .values > div')!;
    const atLaunch = values();
    const h = 844;
    const launch = Array.from({ length: h }, (_, y) => y).find(y => heightAt(viewOf(S.site!), y, h) <= S.site!.alt)!;
    const { t } = S;
    for (const [aside, isSame] of [
      [-6, true],
      [6, true],
      [-40, false]
    ] as const) {
      finger(find('[data-slide^=sky]'))
        .down(200, launch + aside)
        .up();
      S.t = t;
      await settle();
      expect(values() === atLaunch, String(aside)).toBe(isSame);
    }
  });
  it('in a page that scrolls takes a tap, but not the finger that scrolls', async () => {
    await open('open:elfer', 'page:sounding', 'step');
    Object.defineProperty(find('.story'), 'scrollHeight', { value: 3000 });
    const sounding = find('[data-slide^=column]');
    finger(sounding).down(200, 600).to(200, 580).to(200, 400).up();
    expect(S.probe).toBeNull();
    finger(sounding).down(200, 400).up();
    expect(S.probe).toBeGreaterThan(S.site!.alt);
  });
  it('has a ring that is pulled up and down where the pane or the page would move', async () => {
    for (const page of ['windgram', 'sounding']) {
      await open('open:elfer', `page:${page}`, 'step');
      const story = find('.story');
      Object.defineProperty(story, 'scrollHeight', { value: 3000 });
      finger(find(`[data-section=${page}] [data-grip]`))
        .down(200, 500)
        .to(201, 480)
        .to(202, 300)
        .up();
      expect([S.tall, S.probe! > S.site!.alt], page).toEqual([true, true]);
    }
  });
  it('of three days has the hour that is touched', async () => {
    await open('open:elfer', 'page:windgram', 'span:3');
    finger(find('[data-slide^=sky]')).down(380, 300).up();
    expect([dayOf(S.t), S.span]).toEqual([2, 3]);
  });
  it('of a route comes with a pull above its height, and goes with a pull back down', async () => {
    const box = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const isPage = this.matches('.over, .page-names');
      return new DOMRect(0, 0, 390, isPage ? 120 : 60);
    });
    await open('route', 'route-load:stubai');
    const pull = async (from: number, to: number): Promise<void> => {
      const hand = finger(find('.grab'))
        .down(200, from)
        .to(200, (from + to) / 2);
      await pass(200);
      hand.to(200, to).up();
      await settle();
    };
    const low = rests().below;
    await pull(500, 400);
    expect([S.page, rests().below > low]).toEqual(['legs', true]);
    await pull(400, 640);
    expect([S.pane, S.page, rests().below]).toEqual(['route', null, low]);
    /* a new route has no pages yet */
    await open('route');
    await pull(500, 400);
    expect([S.route.points.length, S.page]).toEqual([0, null]);
    box.mockRestore();
  });
  it('is no longer dragged when its pane closes', async () => {
    await open('open:elfer', 'page:meteogram');
    finger(chart()).down(180, 200).to(200, 202);
    await go('close');
    const { t } = S;
    pointer(root, 'pointermove', 220, 202);
    pointer(root, 'pointerup', 220, 202);
    expect(S.t).toBe(t);
  });
  it('scrolls by touch and changes the time with the mouse in the wide layout', async () => {
    resize(DESKTOP);
    await open('open:elfer');
    const beside = (): HTMLElement => find('.wide-side [data-slide^=chart]');
    pointer(beside(), 'pointerdown', 360, 600);
    pointer(beside(), 'pointercancel', 362, 580);
    await settle();
    expect(S.t).toBe(NOON);
    pointer(beside(), 'pointerdown', 360, 600, { pointerType: 'mouse' });
    pointer(beside(), 'pointerup', 360, 600, { pointerType: 'mouse' });
    expect(S.t).toBeGreaterThan(NOON);
    /* a click on a row chooses its model, a drag along the rows an hour */
    await open('open:elfer', 'page:models');
    const row = find('.wide-side [data-slide^=chart-buttons] [data-act]');
    pointer(row, 'pointerdown', 360, 600, { pointerType: 'mouse' });
    pointer(row, 'pointermove', 357, 601, { pointerType: 'mouse' });
    expect(S.t).toBe(NOON);
    pointer(row, 'pointermove', 340, 600, { pointerType: 'mouse' });
    pointer(row, 'pointerup', 340, 600, { pointerType: 'mouse' });
    expect(S.t).toBeGreaterThan(NOON);
  });
});

describe('the time bar', () => {
  it('scrolls to the next days while the hour is held at its edge', async () => {
    await open();
    const hand = finger(find('.timebar [data-slide]')).down(200, 800).to(300, 800).to(389, 800);
    await pass(3000);
    expect(dayOf(S.t)).toBeGreaterThan(1);
    hand.to(200, 800).up();
  });
  it('has its time again when the system cancels the touch, without a message that is over', async () => {
    for (const name of ['days:main', 'bar:main']) {
      await open();
      const bar = find(`[data-slide="${name}"]`);
      toast('star', 'Saved');
      pointer(bar, 'pointerdown', 385, 820);
      pointer(bar, 'pointermove', 370, 820);
      expect(S.t, name).not.toBe(NOON);
      await pass(6000, 200);
      pointer(bar, 'pointercancel', 365, 820);
      await settle();
      expect([S.t, S.message], name).toEqual([NOON, null]);
    }
  });
  it('cancels the hour without undoing another window’s saved places or a new map setting', async () => {
    await open('open:elfer');
    const spot = S.site!;
    const bar = find('[data-slide="bar:main"]');
    const t = S.t;
    pointer(bar, 'pointerdown', 385, 820);
    pointer(bar, 'pointermove', 370, 820);
    expect(S.t).not.toBe(t);
    S.saved = [spot];
    const opacity = 0.37;
    S.map.opacity = opacity;
    pointer(bar, 'pointercancel', 365, 820);
    await settle();
    expect([S.t, S.saved, S.map.opacity]).toEqual([t, [spot], opacity]);
  });
  it('stops the film with a touch, also one that the system cancels', async () => {
    await open('play');
    await pass(1500);
    expect(shownT()).toBeGreaterThan(NOON);
    const bar = find('[data-slide="bar:main"]');
    pointer(bar, 'pointerdown', 385, 820);
    pointer(bar, 'pointermove', 370, 820);
    pointer(bar, 'pointercancel', 365, 820);
    await settle();
    expect([S.play, shownT()]).toEqual([false, S.t]);
  });
  it('keeps a limit and the wing as they were when the system cancels the touch', async () => {
    await open('show:settings');
    const { limits, wing } = S;
    const pulled = async (slide: string): Promise<void> => {
      const el = find(`[data-slide="${slide}"]`);
      vi.spyOn(el, 'clientWidth', 'get').mockReturnValue(360);
      const before = el.getAttribute('aria-valuenow');
      pointer(el, 'pointerdown', 18, 120);
      pointer(el, 'pointermove', 68, 121);
      await pass(100);
      expect(el.getAttribute('aria-valuenow'), slide).not.toBe(before);
      expect([S.limits, S.wing], slide).not.toEqual([limits, wing]);
      pointer(el, 'pointercancel', 68, 121);
      await pass(100);
      expect(el.getAttribute('aria-valuenow'), slide).toBe(before);
    };
    await pulled('limit:wind');
    await go('shut', 'open:elfer', 'glide');
    await pulled('dial:ratio');
    expect([S.limits, S.hasLimits, S.wing]).toEqual([limits, false, wing]);
  });
  it('keeps its days in place during a drag that starts on a past day', async () => {
    await open();
    S.t = NOON - 24;
    await settle();
    const days = finger(find('[data-slide="days:main"]')).down(20, 800);
    for (const x of [80, 82]) {
      days.to(x, 800);
      await settle();
      expect(dayOf(S.t)).toBe(0);
    }
    days.up();
  });
});

describe('a slider', () => {
  it('sets the altitude of the wind: the surface, a height, and the top of the lift', async () => {
    await open('over:wind');
    const column = find('[data-slide=height]');
    Object.defineProperty(column, 'offsetHeight', { value: 236 });
    column.getBoundingClientRect = () => new DOMRect(0, 100, 44, 236);
    const heights = [];
    for (const y of [335, 200, 101]) {
      finger(column).down(20, y).up();
      await settle();
      heights.push(S.map.height);
    }
    expect(heights).toEqual([
      { kind: 'surface' },
      { kind: 'sea', metres: expect.closeTo(3000, -3) as number },
      { kind: 'top' }
    ]);
  });
  it('changes the speed of a route, whose tap changes what it is relative to', async () => {
    await open('route', 'route-load:stubai');
    const speed = (): HTMLElement => find('[data-slide=route-speed]');
    const before = textOf('.route-tools .speed');
    finger(speed()).down(260, 720).to(290, 722).to(365, 722).up();
    await settle();
    expect([before, textOf('.route-tools .speed'), S.route.overGround]).toEqual(['20km/h', '30km/h', false]);
    finger(speed()).down(260, 720).up();
    await settle();
    expect([S.route.overGround, nameOf('.route-tools .speed')]).toEqual([
      true,
      expect.stringMatching(/^Average speed 30 km\/h, wind included/)
    ]);
  });
  it('turns with a drag that starts on one of its buttons', async () => {
    await open('open:elfer', 'glide');
    const { ratio } = S.wing;
    finger(find('.dial > button:last-child')).down(40, 720).to(60, 720).to(90, 720).up();
    expect(S.wing.ratio).toBeGreaterThan(ratio + 0.5);
  });
  it('follows the finger during redraws', async () => {
    await open('open:elfer', 'glide', 'tap:195912,129480');
    const { startHeight } = S.glide;
    const pull = finger(find('[data-slide="glide-start"]')).down(380, 500);
    for (const y of [490, 470, 450]) {
      pull.to(380, y);
      await settle();
    }
    pull.up();
    expect([S.glide.startHeight > startHeight, S.glide.startHeight < startHeight + 400]).toEqual([true, true]);
  });
  it('turns the cut through the airspace to the side of the compass that is touched', async () => {
    await open('open:elfer', 'zone:');
    const SIDES = [
      [195, 2],
      [388, 422],
      [195, 842],
      [2, 422]
    ] as const;
    const azimuths = SIDES.map(([x, y]) => {
      finger(find('[data-slide=azimuth]')).down(x, y).up();
      return S.zone!.azimuth;
    });
    expect(azimuths).toEqual([0, 90, 180, 270]);
  });
});

describe('a tap', () => {
  it('may move by a few pixels', async () => {
    await open('layer:climb');
    finger(find('.key')).down(80, 700).to(86, 704).up();
    expect(S.isPicking).toBe(true);
  });
  it('is not the click after a drag, also not a late one', async () => {
    await open('open:elfer');
    const acts: string[] = [];
    const off = watch(name => acts.push(name));
    /* a drag on the picture changes the hour, a tap opens the day */
    finger(find('[data-slide=turn]')).down(200, 700).to(230, 700).to(260, 700).up();
    await pass(120);
    find('[data-slide=turn]').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect([hourOf(S.t), acts]).toEqual([NOON + 2, []]);
    finger(find('[data-slide=turn]')).down(200, 700).up();
    off();
    expect(acts).toEqual(['page']);
  });
  it('is not the second one of a double tap on what the first one brought under the finger', async () => {
    /** Taps on an element, and right after it at the same place on what is there then. */
    const twice = async (first: string, second: string, pause = 0): Promise<void> => {
      await pass(LATE_MS);
      finger(find(first)).down(200, 700).up();
      await settle();
      await pass(pause);
      finger(find(second)).down(200, 700).up();
      await settle();
    };
    await open('open:elfer');
    await twice('.head [data-act=step]', '.page-names [data-act="page:meteogram"]');
    expect(S.page).toBe('windgram');
    await open('list:view');
    await twice('[data-act=board]', '.board-row');
    expect(S.pane).toBe('board');
    await open('list:view');
    await twice('[data-act=board]', '.board-row', LATE_MS);
    expect(S.pane).toBe('launch');
    /* the same button counts twice */
    await open();
    await twice('[data-act=board]', '[data-act=board]');
    expect(S.pane).toBeNull();
  });
  it('is not a tap with a second finger on the screen', async () => {
    const heard: string[] = [];
    slider('probe-test', {
      start: ({ arg }) => heard.push(`${arg} down`),
      move: ({ arg, dx }) => heard.push(`${arg} ${dx}`),
      end: ({ arg }, isTap) => heard.push(`${arg} ${isTap ? 'tap' : 'up'}`)
    });
    await open();
    root.insertAdjacentHTML('beforeend', '<i data-slide="probe-test:a"></i><i data-slide="probe-test:b"></i>');
    const [a, b] = ['a', 'b'].map((arg, i) => finger(find(`[data-slide="probe-test:${arg}"]`), i + 1));
    a!.down(10, 10).to(40, 10);
    b!.down(200, 10);
    a!.to(90, 10).up();
    b!.up();
    for (const probe of findAll('[data-slide^=probe-test]')) probe.remove();
    expect(heard).toEqual(['a down', 'a 30', 'a up', 'b down', 'b tap']);
  });
  it('does not carry a drag into the next button that handles its own pointerdown', async () => {
    await open('show:settings');
    const limit = find('[data-slide="limit:wind"]');
    vi.spyOn(limit, 'clientWidth', 'get').mockReturnValue(360);
    finger(limit).down(20, 120).to(80, 120).up();
    const pin = document.createElement('button');
    const clicked = vi.fn();
    pin.addEventListener('pointerdown', event => event.stopPropagation());
    pin.addEventListener('click', clicked);
    root.append(pin);
    finger(pin).down(220, 350).up();
    pin.remove();
    expect(clicked).toHaveBeenCalledOnce();
  });
  it('does not activate a local Share button on release after its tip', async () => {
    const share = vi.fn(async () => {});
    vi.stubGlobal('navigator', { share });
    await open('open:elfer', 'show:share');
    const send = find('[aria-label="Send link and forecast"]');
    const hold = finger(send).down(100, 240);
    await pass(1.2 * HOLD_MS);
    hold.up();
    expect(share).not.toHaveBeenCalled();
    send.click(); // Keyboard activation has no pointer sequence.
    expect(share).toHaveBeenCalledOnce();
  });
  it('is not the end of a long press on the map, which has brought a pane under the finger', async () => {
    await open();
    const map = finger(find('[data-map]')).down(200, 600);
    await pass(1.2 * HOLD_MS);
    expect(S.pane).toBe('launch');
    map.up();
    const click = (): boolean =>
      find('.sky').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    click();
    expect(S.page).toBeNull();
    await pass(LATE_MS);
    pointer(find('.sky'), 'pointerdown', 200, 600);
    pointer(find('.sky'), 'pointerup', 200, 600);
    click();
    expect(S.page).toBe('windgram');
  });
  it('on the map only closes the list of layers, and the glide below it keeps its goal', async () => {
    await open('open:elfer', 'glide', 'tap:195912,129480', 'layers');
    const { goal } = S.glide;
    finger(find('[data-map]')).down(100, 300).up();
    await pass(LATE_MS);
    expect([S.isPicking, S.pane, S.glide.goal]).toEqual([false, 'glide', goal]);
  });
  it('ends the naming of a place, and opens no other one', async () => {
    await open();
    const { x, y } = S.map;
    await go(`here:${x},${y}`, 'save', 'rename');
    const { id } = S.site!;
    expect(S.naming).toBe(true);
    await go(`tap:${x + 60},${y + 60}`);
    expect([S.naming, S.site?.id]).toEqual([false, id]);
  });
});
it('shows at once which button waits for its code', async () => {
  await open();
  let arrive = (): void => {};
  const part = new Promise<void>(done => {
    arrive = done;
  });
  const slow = 'slow' as CommandName;
  defineLazy([slow], () => part.then(() => define({ [slow]() {} })));
  const button = find('[data-act="show:search"]');
  button.dataset['act'] = 'slow';
  const isBusy = (): boolean => 'busy' in button.dataset;
  await tap('[data-act=slow]');
  expect(isBusy()).toBe(true);
  await tap('[data-act=play]');
  expect([isBusy(), findAll('[data-busy]').length]).toEqual([true, 1]);
  arrive();
  await settle();
  expect(isBusy()).toBe(false);
  button.dataset['act'] = 'show:search';
});
