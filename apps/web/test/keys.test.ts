// @vitest-environment happy-dom
/** Keyboard shortcuts and the keys in text fields. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watch } from '../src/core/run.ts';
import { frame } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { KEYS } from '../src/pages/more/Keys.tsx';
import { openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { root } = phone;

/** A key in the list, and the event of the browser. */
const NAMES: Readonly<Record<string, string>> = {
  '←': 'ArrowLeft',
  '→': 'ArrowRight',
  '↑': 'ArrowUp',
  '↓': 'ArrowDown',
  PgUp: 'PageUp',
  PgDn: 'PageDown',
  Space: ' ',
  Esc: 'Escape',
  Enter: 'Enter',
  '−': '-'
};
/** Presses a key of the list on the element with the focus. */
function press(name: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const key = name.replace(/^(Shift|Ctrl) /, '');
  const event = new KeyboardEvent('keydown', {
    key: NAMES[key] ?? key.toLowerCase(),
    shiftKey: name.startsWith('Shift '),
    ctrlKey: name.startsWith('Ctrl '),
    bubbles: true,
    cancelable: true,
    ...init
  });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
}
const seen = (): string => JSON.stringify([S.map, S.t, S.theme, S.model, S.tall]);
const { w, h } = frame;
afterEach(() => {
  Object.assign(frame, { w, h });
});

const SIZES = [
  { w: 390, h: 844 },
  { w: 1280, h: 800 }
];
/** Undo needs a change to a route. */
const LISTED = KEYS.flatMap(({ keys }) => keys).filter(key => key !== 'Ctrl Z');
it.each(SIZES.flatMap(size => LISTED.map(key => ({ ...size, key }))))(
  'the listed shortcut "$key" does something at $w × $h',
  async ({ key, ...size }) => {
    Object.assign(frame, size);
    await phone.walk([]);
    /* a button with the focus handles Enter and Space itself */
    (document.activeElement as HTMLElement | null)?.blur();
    await phone.go('open:elfer');
    const heard = vi.fn();
    const off = watch(heard);
    const before = seen();
    const { defaultPrevented } = press(key);
    await phone.settle();
    const didSomething = heard.mock.calls.length > 0 || seen() !== before;
    off();
    dispatchEvent(new Event('blur'));
    expect({ defaultPrevented, didSomething }).toEqual({
      defaultPrevented: true,
      didSomething: true
    });
  }
);

describe('a held key', () => {
  const hold = (key: string): void => {
    press(key);
    for (let i = 0; i < 3; i++) press(key, { repeat: true });
  };
  it('repeats a step', async () => {
    await phone.walk([]);
    const { t } = S;
    hold('→');
    expect(S.t).toBe(t + 4);
  });
  it('runs any other command once, and is not left to the browser', async () => {
    await phone.walk([]);
    hold('L');
    expect(S.pane).toBe('layers');
    expect(press('L', { repeat: true }).defaultPrevented).toBe(true);
  });
});
it('E returns from satellite pictures to the last map style', async () => {
  await phone.walk([]);
  for (const theme of ['chart', 'slate', 'stone'] as const) {
    S.theme = theme;
    press('E');
    expect(S.theme).toBe('sat');
    press('E');
    expect(S.theme).toBe(theme);
  }
});
it('Ctrl Z takes back a change of the route, but not below a page', async () => {
  await phone.walk(['route', 'tap:195900,128900', 'tap:195960,128840', 'show:share']);
  press('Ctrl Z');
  expect(S.route.points).toHaveLength(2);
  await phone.go('shut');
  press('Ctrl Z');
  expect(S.route.points).toHaveLength(1);
});

describe('in the search', () => {
  const field = (): HTMLInputElement => root.querySelector<HTMLInputElement>('input[data-type=search]')!;
  const type = async (text: string): Promise<void> => {
    field().value = text;
    field().dispatchEvent(new Event('input', { bubbles: true }));
    await phone.settle();
  };
  it('letters belong to the field, and Escape closes the page', async () => {
    await phone.walk(['show:search']);
    expect(document.activeElement === field()).toBe(true);
    expect([press('g').defaultPrevented, S.full]).toEqual([false, 'search']);
    expect([press('Esc').defaultPrevented, S.full]).toEqual([true, null]);
  });
  it('Enter opens the first result with the focus, or the typed position', async () => {
    await phone.walk(['show:search']);
    await type('Seegrube');
    press('Enter');
    await phone.settle();
    expect([S.full, S.site?.id]).toEqual([null, 'seegrube']);
    expect(document.activeElement?.closest('[data-pane-page]')).not.toBeNull();
    await phone.walk(['show:search']);
    await type('47.1, 11.32');
    press('Enter');
    await phone.settle();
    expect([S.full, S.site?.lat.toFixed(1)]).toEqual([null, '47.1']);
  });
  it('arrow keys move between the field and the results', async () => {
    await phone.walk(['show:search']);
    const lines = [...root.querySelectorAll<HTMLElement>('.page .line')];
    expect(lines.length).toBeGreaterThan(2);
    const at = (): number => lines.indexOf(document.activeElement as HTMLElement);
    const way = ['↓', '↓', '↑', '↑'].map(key => {
      press(key);
      return at();
    });
    expect(way).toEqual([0, 1, 0, -1]);
    expect(document.activeElement === field()).toBe(true);
  });
});
it('the space bar hides the layer until it is released, or until the window loses the focus', async () => {
  await phone.walk([]);
  const ends: readonly (() => void)[] = [
    () => document.body.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true })),
    () => dispatchEvent(new Event('blur'))
  ];
  for (const end of ends) {
    press('Space');
    expect(S.map.hidesLayer).toBe(true);
    end();
    expect(S.map.hidesLayer).toBe(false);
  }
});
