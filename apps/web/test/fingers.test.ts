// @vitest-environment happy-dom
/** Taps, drags and second fingers. In this page every element has a size of 390 × 844 at the top left. */
import { describe, expect, it, vi } from 'vitest';
import { HOLD_MS } from '@av/map';
import { watch } from '../src/core/run.ts';
import { frame } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { dayOf, hourOf } from '../src/core/time.ts';
import { slider } from '../src/core/touch.ts';
import { rests } from '../src/parts/pane/index.ts';
import { finger, pointer } from './hand.ts';
import { eventually, NOON, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { root } = phone;
Element.prototype.getBoundingClientRect = function () {
  return this.isConnected ? new DOMRect(0, 0, 390, 844) : new DOMRect();
};
const find = (query: string): HTMLElement => root.querySelector<HTMLElement>(query)!;
const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

it('selects an hour with a tap and a horizontal drag, and moves the pane with a vertical one', async () => {
  await phone.walk(['open:elfer', 'page:meteogram']);
  const chart = (): HTMLElement => find('[data-section=meteogram] [data-slide^=chart]');
  finger(chart()).down(330, 200).up();
  const tapped = hourOf(S.t);
  expect(tapped).toBeGreaterThan(NOON);
  finger(chart()).down(330, 200).to(200, 204).to(120, 204).up();
  expect(hourOf(S.t)).toBeLessThan(tapped);
  await phone.settle();
  const [low] = rests();
  finger(chart()).down(200, 600).to(200, 580).to(200, 300).up();
  await eventually(() => {
    expect(S.tall).toBe(true);
  });
  expect(rests()[0]).toBeGreaterThan(low);
});
it('selects a day of the week view with a tap and closes the view', async () => {
  await phone.walk(['open:elfer', 'week']);
  expect([dayOf(S.t), S.week]).toEqual([0, true]);
  finger(find('[data-slide=week]')).down(200, 300).up();
  expect([dayOf(S.t), S.week, S.page]).toEqual([3, false, 'windgram']);
});

it('ends a gesture when another finger is added', async () => {
  const heard: string[] = [];
  slider('probe-test', {
    start: ({ arg }) => heard.push(`${arg} down`),
    move: ({ arg, dx }) => heard.push(`${arg} ${dx}`),
    end: ({ arg }, isTap) => heard.push(`${arg} ${isTap ? 'tap' : 'up'}`)
  });
  await phone.walk([]);
  root.insertAdjacentHTML('beforeend', '<i data-slide="probe-test:a"></i><i data-slide="probe-test:b"></i>');
  const [a, b] = ['a', 'b'].map((arg, i) => finger(find(`[data-slide="probe-test:${arg}"]`), i + 1));
  a!.down(10, 10).to(40, 10);
  b!.down(200, 10);
  a!.to(90, 10).up();
  b!.up();
  expect(heard).toEqual(['a down', 'a 30', 'a up', 'b down', 'b tap']);
});
it('ignores the click after a drag, also a late one', async () => {
  await phone.walk(['open:elfer']);
  const acts: string[] = [];
  const off = watch(name => acts.push(name));
  /* a drag on the picture changes the hour, a tap opens the day */
  finger(find('[data-slide=turn]')).down(200, 700).to(230, 700).to(260, 700).up();
  await wait(120);
  find('[data-slide=turn]').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  expect([hourOf(S.t), acts]).toEqual([NOON + 2, []]);
  finger(find('[data-slide=turn]')).down(200, 700).up();
  off();
  expect(acts).toEqual(['page']);
});
describe('the second tap of a double tap', () => {
  const LATE_MS = 400;
  /** Taps on an element, and right after it at the same place on what is there then. */
  async function twice(first: string, second: string, pause = 0): Promise<void> {
    await wait(LATE_MS);
    finger(find(first)).down(200, 700).up();
    if (pause) await wait(pause);
    finger(find(second)).down(200, 700).up();
    await phone.settle();
  }
  it('does not count for what the first one brought under the finger', async () => {
    await phone.walk(['open:elfer']);
    await twice('.head [data-act=step]', '.page-names [data-act="page:meteogram"]');
    expect(S.page).toBe('windgram');
    await phone.walk(['list:view']);
    await twice('[data-act=board]', '.board-row');
    expect(S.pane).toBe('board');
    await phone.walk(['list:view']);
    await twice('[data-act=board]', '.board-row', LATE_MS);
    expect(S.pane).toBe('launch');
  });
  it('does not follow a link', async () => {
    await phone.walk(['show:sources']);
    await wait(LATE_MS);
    finger(find('.page [data-act]')).down(200, 300).up();
    const link = find('a[href^="http"]');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
    pointer(link, 'pointerdown', 200, 300);
    pointer(link, 'pointerup', 200, 300);
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
  });
  it('counts for the same button', async () => {
    await phone.walk([]);
    await twice('[data-act=board]', '[data-act=board]');
    expect(S.pane).toBeNull();
  });
});
it('scrolls to the next days while the hour is held at the edge of the bar', async () => {
  /* frames that are earlier than the timer before them, as in Chrome */
  const nextFrame = requestAnimationFrame;
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => nextFrame(now => run(now - 20)));
  await phone.walk([]);
  const hand = finger(find('.timebar [data-slide]')).down(200, 800).to(300, 800).to(389, 800);
  await eventually(() => {
    expect(dayOf(S.t)).toBeGreaterThan(1);
  });
  hand.to(200, 800).up();
  vi.unstubAllGlobals();
});
it('accepts a tap that moves by a few pixels', async () => {
  await phone.walk(['layer:climb']);
  finger(find('.key')).down(80, 700).to(86, 704).up();
  expect(S.pane).toBe('layers');
});
it('sets a slider to the position of a tap', async () => {
  await phone.walk(['over:wind']);
  finger(find('[data-slide=height]')).down(20, 0).up();
  expect(S.map.height).toEqual({ kind: 'top' });
});
it('turns a dial with a drag that starts on one of its buttons', async () => {
  await phone.walk(['open:elfer', 'glide']);
  const { ratio } = S.wing;
  finger(find('.dial > button:last-child')).down(40, 720).to(60, 720).to(90, 720).up();
  expect(S.wing.ratio).toBeGreaterThan(ratio + 0.5);
});
it('turns the cut through the airspace to the side of the compass that is touched', async () => {
  await phone.walk(['open:elfer', 'zone:']);
  const sides = [
    [195, 2],
    [388, 422],
    [195, 842],
    [2, 422]
  ] as const;
  const azimuths = sides.map(([x, y]) => {
    finger(find('[data-slide=azimuth]')).down(x, y).up();
    return S.zone!.azimuth;
  });
  expect(azimuths).toEqual([0, 90, 180, 270]);
});
it('ends a drag when its pane closes', async () => {
  await phone.walk(['open:elfer', 'page:meteogram']);
  finger(find('[data-section=meteogram] [data-slide^=chart]')).down(180, 200).to(200, 202);
  await phone.go('close');
  const { t } = S;
  pointer(root, 'pointermove', 220, 202);
  pointer(root, 'pointerup', 220, 202);
  expect(S.t).toBe(t);
});
it('shows the name of a day after a long press without opening it', async () => {
  await phone.walk([]);
  const day = finger(find('.days > [role=tab][aria-selected=true]')).down(20, 820);
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.tip')?.hidden).toBe(false), 2 * HOLD_MS);
  day.up();
  expect([S.pane, S.week]).toEqual([null, false]);
});
describe('the mouse', () => {
  const MOUSE = { pointerType: 'mouse' };
  const tip = (): HTMLElement | null => document.querySelector<HTMLElement>('.tip:not([hidden])');
  const rest = async (on: Element): Promise<void> => {
    pointer(on, 'pointerover', 20, 20, MOUSE);
    await vi.waitFor(() => expect(tip()).not.toBeNull(), 2 * HOLD_MS);
  };
  it('shows the name of a button at rest, in the look of the app', async () => {
    await phone.walk([]);
    const layers = find('[data-act=layers]');
    for (const [theme, look] of [
      ['stone', 'light'],
      ['slate', 'dark']
    ] as const) {
      S.theme = theme;
      await rest(layers);
      expect([tip()!.textContent, tip()!.dataset['look']]).toEqual(['Layers', look]);
      pointer(layers, 'pointermove', 60, 20, MOUSE);
      expect(tip()).toBeNull();
    }
  });
  it('clicks, however long its button is down', async () => {
    await phone.walk([]);
    const layers = find('[data-act=layers]');
    await rest(layers);
    pointer(layers, 'pointerdown', 20, 20, MOUSE);
    expect(tip()).toBeNull();
    await wait(1.2 * HOLD_MS);
    pointer(layers, 'pointerup', 20, 20, MOUSE);
    layers.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(S.pane).toBe('layers');
  });
});
it('restores the time when the system cancels the touch', async () => {
  for (const name of ['days:main', 'bar:main']) {
    await phone.walk([]);
    const bar = find(`[data-slide="${name}"]`);
    pointer(bar, 'pointerdown', 385, 820);
    pointer(bar, 'pointermove', 370, 820);
    expect(S.t, name).not.toBe(NOON);
    pointer(bar, 'pointercancel', 365, 820);
    await phone.settle();
    expect(S.t, name).toBe(NOON);
  }
});
describe('in the wide layout', () => {
  const phoneSize = { ...frame };
  it('scrolls the charts by touch and changes the time with the mouse', async () => {
    Object.assign(frame, { w: 1280, h: 800 });
    await phone.walk(['open:elfer']);
    const chart = (): HTMLElement => find('.wide-side [data-slide^=chart]');
    pointer(chart(), 'pointerdown', 360, 600);
    pointer(chart(), 'pointercancel', 362, 580);
    await phone.settle();
    expect(S.t).toBe(NOON);
    pointer(chart(), 'pointerdown', 360, 600, { pointerType: 'mouse' });
    expect(S.t).toBeGreaterThan(NOON);
    pointer(chart(), 'pointerup', 360, 600, { pointerType: 'mouse' });
    Object.assign(frame, phoneSize);
  });
});

it('keeps the days in place during a drag that starts on a past day', async () => {
  await phone.walk([]);
  S.t = NOON - 24;
  await phone.settle();
  const days = finger(find('[data-slide="days:main"]')).down(20, 800);
  days.to(80, 800);
  await phone.settle();
  expect(dayOf(S.t)).toBe(0);
  days.to(82, 800);
  await phone.settle();
  days.up();
  await phone.settle();
  expect(dayOf(S.t)).toBe(0);
});
it('moves the start height of a glide during redraws', async () => {
  await phone.walk(['open:elfer', 'glide']);
  const { startHeight } = S.glide;
  const pull = finger(find('[data-slide="glide-start"]')).down(380, 500);
  for (const y of [490, 470, 450]) {
    pull.to(380, y);
    await phone.settle();
  }
  pull.up();
  expect(S.glide.startHeight).toBeGreaterThan(startHeight);
  expect(S.glide.startHeight).toBeLessThan(startHeight + 400);
});
