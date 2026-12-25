// @vitest-environment happy-dom
/** Fingers on the glass: what a tap, a pull and a second finger mean. In this page every element reaches from the top left to 390 × 844. */
import { expect, it, vi } from 'vitest';
import { watch } from '../src/core/run.ts';
import { S } from '../src/core/state.ts';
import { dayOf, hourOf } from '../src/core/time.ts';
import { slider } from '../src/core/touch.ts';
import { rests } from '../src/parts/pane/index.ts';
import { NOON, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { root } = phone;
Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 390, 844);
const find = (query: string): HTMLElement => root.querySelector<HTMLElement>(query)!;

/** A finger on an element, by the way it goes. */
function finger(on: Element, id = 1) {
  const send = (type: string, [clientX, clientY]: readonly [number, number]): void => {
    on.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX, clientY, bubbles: true }));
  };
  let at: readonly [number, number] = [0, 0];
  const hand = {
    down(x: number, y: number) {
      at = [x, y];
      send('pointerdown', at);
      return hand;
    },
    to(x: number, y: number) {
      at = [x, y];
      send('pointermove', at);
      return hand;
    },
    up() {
      send('pointerup', at);
      on.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    }
  };
  return hand;
}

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
  await vi.waitFor(() => {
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
it('does nothing more with the click that ends a pull', async () => {
  await phone.walk(['open:elfer']);
  const acts: string[] = [];
  const off = watch(name => acts.push(name));
  /* the picture turns the clock when it is pulled, and opens the day when it is tapped */
  finger(find('[data-slide=turn]')).down(200, 700).to(230, 700).to(260, 700).up();
  expect([hourOf(S.t), acts]).toEqual([NOON + 2, []]);
  await new Promise(done => setTimeout(done, 80));
  finger(find('[data-slide=turn]')).down(200, 700).up();
  off();
  expect(acts).toEqual(['page']);
});
