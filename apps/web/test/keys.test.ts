// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { watch } from '../src/core/run.ts';
import { frame } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { KEYS } from '../src/pages/more/Keys.tsx';
import { openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();

/** What the list calls a key, and what the browser does. */
const NAMES: Readonly<Record<string, string>> = {
  '←': 'ArrowLeft',
  '→': 'ArrowRight',
  PgUp: 'PageUp',
  PgDn: 'PageDown',
  Space: ' ',
  Esc: 'Escape',
  Enter: 'Enter',
  '−': '-'
};
/** Undo only means something once a route is drawn. */
const LISTED = KEYS.flatMap(({ keys }) => keys).filter(key => key !== 'Ctrl Z');
function press(key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: NAMES[key] ?? key.toLowerCase(),
    bubbles: true,
    cancelable: true
  });
  document.body.dispatchEvent(event);
  return event;
}
const SIZES = [
  { w: 390, h: 844 },
  { w: 1280, h: 800 }
];
it.each(SIZES)('knows every key it lists, at $w × $h', { timeout: 40_000 }, async size => {
  Object.assign(frame, size);
  const heard = vi.fn();
  const off = watch(heard);
  const seen = (): string => JSON.stringify([S.map, S.t, S.theme, S.model, S.tall]);
  const dead: string[] = [];
  for (const key of LISTED) {
    await phone.walk(['open:elfer']);
    const before = seen();
    heard.mockClear();
    const { defaultPrevented } = press(key);
    await phone.settle();
    const didSomething = heard.mock.calls.length > 0 || seen() !== before;
    if (!defaultPrevented || !didSomething) dead.push(key);
    dispatchEvent(new Event('blur'));
  }
  off();
  Object.assign(frame, SIZES[0]);
  expect(dead).toEqual([]);
});
it('leaves letters to a field, and Escape to nobody', async () => {
  await phone.walk(['show:find']);
  const field = phone.root.querySelector<HTMLInputElement>('input')!;
  const typed = (key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect([typed('g'), typed('Enter'), S.full]).toEqual([false, false, 'find']);
  expect([typed('Escape'), S.full]).toEqual([true, null]);
});
