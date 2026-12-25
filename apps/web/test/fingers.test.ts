// @vitest-environment happy-dom
/** Taps, drags and second fingers. In this page every element reaches from the top left to 390 × 844. */
import { describe, expect, it, vi } from 'vitest';
import { HOLD_MS } from '@av/map';
import { watch } from '../src/core/run.ts';
import { frame } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { dayOf, hourOf } from '../src/core/time.ts';
import { slider } from '../src/core/touch.ts';
import { mapStage } from '../src/map/MapView.tsx';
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

it('reads the hour under a tap and under a pull, and moves the pane when it goes up', async () => {
  await phone.walk(['open:elfer', 'page:why']);
  const chart = (): HTMLElement => find('[data-section=why] [data-slide^=chart]');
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
it('picks a day of the unrolled week with a tap, and rolls it up again', async () => {
  await phone.walk(['open:elfer', 'week']);
  expect([dayOf(S.t), S.week]).toEqual([0, true]);
  finger(find('[data-slide=week]')).down(200, 300).up();
  expect([dayOf(S.t), S.week, S.page]).toEqual([3, false, 'sky']);
});

it('ends what one finger does when another comes down', async () => {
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
it('ignores the click after a drag, however late it comes', async () => {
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
it('accepts a tap that slips by a few pixels', async () => {
  await phone.walk(['layer:climb']);
  finger(find('.key')).down(80, 700).to(86, 704).up();
  expect(S.pane).toBe('layers');
});
it('sets a slider to the place of a tap', async () => {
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
it('stops a slider whose pane closes during the drag', async () => {
  await phone.walk(['open:elfer', 'page:why']);
  finger(find('[data-section=why] [data-slide^=chart]')).down(180, 200).to(200, 202);
  await phone.go('close');
  const { t } = S;
  pointer(root, 'pointermove', 220, 202);
  pointer(root, 'pointerup', 220, 202);
  expect(S.t).toBe(t);
});
it('shows the name of a day after a long press, and does not open it', async () => {
  await phone.walk([]);
  const day = finger(find('.days > [role=tab][aria-selected=true]')).down(20, 820);
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.tip')?.hidden).toBe(false), 2 * HOLD_MS);
  day.up();
  expect([S.pane, S.week]).toEqual([null, false]);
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
it('brings a moving map to rest under the finger that stops it', async () => {
  await phone.walk([]);
  const { el } = mapStage()!;
  const throwing = finger(el).down(300, 400);
  for (let x = 270; x >= 60; x -= 30) {
    await wait(12);
    throwing.to(x, 400);
  }
  throwing.up();
  await wait(60);
  finger(el, 2).down(150, 330).up();
  await wait(700);
  expect([mapStage()!.busy, S.pane]).toEqual([false, null]);
});
describe('on a big screen', () => {
  const phoneSize = { ...frame };
  it('scrolls the charts with a finger, and scrubs them at once with a mouse', async () => {
    Object.assign(frame, { w: 1024, h: 768 });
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

it('keeps the days under a finger that leaves yesterday', async () => {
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
it('turns the grip of a glide under the finger, whatever is drawn meanwhile', async () => {
  await phone.walk(['open:elfer', 'glide']);
  const { extra } = S.glide;
  const pull = finger(find('[data-slide="glide-start"]')).down(380, 500);
  for (const y of [490, 470, 450]) {
    pull.to(380, y);
    await phone.settle();
  }
  pull.up();
  expect(S.glide.extra).toBeGreaterThan(extra);
  expect(S.glide.extra).toBeLessThan(extra + 400);
});
