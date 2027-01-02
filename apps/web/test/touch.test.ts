/** Chart drags, the time bar and sliders. */
import { describe, expect, it, vi } from 'vitest';
import { dayOf, define, defineLazy, hourOf, S, scrubAxis, shownT, toast, type CommandName } from '@av/state/testing';
import { heightAt } from '@av/charts';
import { rests } from '../src/parts/pane/index.ts';
import { viewOf } from '../src/paint/view.ts';
import { fillScreen, finger, pointer } from './hand.ts';
import {
  barsNow,
  changed,
  DESKTOP,
  find,
  findAll,
  go,
  nameOf,
  NOON,
  open,
  pass,
  resize,
  root,
  settle,
  tap,
  textOf,
  use
} from './app.ts';

fillScreen();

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
      const ring = () => find(`[data-section=${page}] [data-grip]`);
      const cursor = ring();
      finger(cursor).down(200, 500).to(201, 480).to(202, 300).up();
      await settle();
      expect(ring()).toBe(cursor);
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
  it('never continues a drag on a new chart with the same slider name', async () => {
    await open('open:elfer', 'page:meteogram');
    const old = chart();
    finger(old).down(100, 200).to(180, 202);
    await go('close');
    await go('open:elfer', 'page:meteogram');
    expect(old.isConnected).toBe(false);
    expect(chart().dataset['slide']).toBe(old.dataset['slide']);
    const { t } = S;
    pointer(root, 'pointermove', 380, 202);
    pointer(root, 'pointerup', 380, 202);
    expect(S.t).toBe(t);
    finger(chart()).down(320, 200).up();
    expect(S.t).not.toBe(t);
  });
  it('scrolls by touch and changes the time with the mouse in the wide layout', async () => {
    resize(DESKTOP);
    /* the Windgram has hours of its own, and takes the time from the mouse itself */
    await open('open:elfer');
    const sky = find('.wide-side [data-slide^=sky]');
    pointer(sky, 'pointerdown', 360, 600, { pointerType: 'mouse' });
    pointer(sky, 'pointerup', 360, 600, { pointerType: 'mouse' });
    expect(S.t).toBeGreaterThan(NOON);
    /* the Meteogram keeps the scale of hours below it (HOURLY in Everything.tsx) */
    await open('open:elfer', 'page:meteogram');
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
  it.each(['blur', 'lostpointercapture', 'hidden', 'feed'])('ends time ownership on %s', async reason => {
    await open();
    for (const name of ['days:main', 'bar:main']) {
      const bar = find(`[data-slide="${name}"]`);
      const hand = finger(bar).down(140, 820).to(365, 820);
      await settle();
      expect(scrubAxis()).toBe(name === 'days:main' ? 'day' : 'hour');
      pointer(bar, 'lostpointercapture', 365, 820, { pointerId: 2 });
      expect(scrubAxis()).not.toBeNull();
      if (reason === 'blur') window.dispatchEvent(new Event('blur'));
      if (reason === 'lostpointercapture') pointer(bar, reason, 365, 820);
      if (reason === 'feed') use(changed({}));
      if (reason === 'hidden') {
        const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
        hidden.mockRestore();
      }
      await settle();
      hand.to(90, 820).up();
      expect([scrubAxis(), S.t]).toEqual([null, NOON]);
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
      /* a dial has its slider inside, beside its buttons */
      const value = (): string | null =>
        (el.closest('[role=slider]') ?? el.querySelector('[role=slider]'))!.getAttribute('aria-valuenow');
      const before = value();
      pointer(el, 'pointerdown', 18, 120);
      pointer(el, 'pointermove', 68, 121);
      await pass(100);
      expect(value(), slide).not.toBe(before);
      expect([S.limits, S.wing], slide).not.toEqual([limits, wing]);
      pointer(el, 'pointercancel', 68, 121);
      await pass(100);
      expect(value(), slide).toBe(before);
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
      expect.stringMatching(/^30 km\/h average speed, wind included/)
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
    const grip = find('[data-slide="glide-start"]');
    const pull = finger(grip).down(380, 500);
    for (const y of [490, 470, 450]) {
      pull.to(380, y);
      await settle();
      expect(grip.isConnected).toBe(true);
      expect(grip.getAttribute('aria-valuenow')).toBe(String(Math.round(S.glide.startHeight)));
    }
    pull.up();
    expect([S.glide.startHeight > startHeight, S.glide.startHeight < startHeight + 400]).toEqual([true, true]);
  });
  it('keeps the hours of a glide on the time bar while a dial is held, and follows its last step after', async () => {
    await open('open:elfer', 'glide', 'tap:195912,129480', 'glide-tune');
    const verdicts = (): string => String(barsNow().map(({ verdict }) => verdict));
    const before = verdicts();
    const dial = finger(find('[data-slide="dial:goalHeight"]')).down(20, 720).to(380, 720);
    await settle();
    const held = verdicts();
    dial.up();
    /* without a render of its own: the end of the hold draws */
    await pass(1000);
    expect(held).toBe(before);
    expect(verdicts()).not.toBe(before);
  });
  it('does not follow a replaced dial and still rolls back the original edit on cancellation', async () => {
    await open('open:elfer', 'glide');
    const ratio = S.wing.ratio;
    const dial = find('[data-slide="dial:ratio"]');
    finger(dial).down(20, 720).to(95, 720);
    const during = S.wing.ratio;
    expect(during).not.toBe(ratio);
    await go('close');
    await go('open:elfer', 'glide');
    expect(dial.isConnected).toBe(false);
    const other = find('[data-slide="dial:ratio"]');
    pointer(other, 'pointermove', 180, 720);
    expect(S.wing.ratio).toBe(during);
    pointer(other, 'pointercancel', 180, 720);
    expect(S.wing.ratio).toBe(ratio);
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
  /* a status that is there before the wait, so screen readers say it */
  const region = find('.app > [role=status]:last-child');
  await tap('[data-act=slow]');
  expect([isBusy(), region.isConnected, region.textContent]).toEqual([true, true, 'Loading']);
  await tap('[data-act=play]');
  expect([isBusy(), findAll('[data-busy]').length]).toEqual([true, 1]);
  arrive();
  await settle();
  expect([isBusy(), region.textContent]).toEqual([false, '']);
  button.dataset['act'] = 'show:search';
});
