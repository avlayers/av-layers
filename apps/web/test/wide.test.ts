// @vitest-environment happy-dom
/** The wide layout: the pages of a launch, and naming a place. */
import { expect, it } from 'vitest';
import { act } from '../src/core/run.ts';
import { frame } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { pagesOf } from '../src/launch/pages.tsx';
import { faults } from './faults.ts';
import { openPhone, quietly } from './phone.ts';
import { SCREENS } from './screens.ts';

quietly();
const phone = await openPhone({ w: 1280, h: 800 });
const { root } = phone;

const pages = () => [...root.querySelectorAll<HTMLElement>('[data-section]')].map(({ dataset }) => dataset['section']!);

it.each([1280, 1920])('has every page of a launch once, at a width of %i px', async w => {
  Object.assign(frame, { w });
  await phone.walk(['open:elfer', 'big']);
  expect(pages().toSorted()).toEqual(
    pagesOf(S.site!)
      .map(({ id }) => id)
      .toSorted()
  );
  expect(faults(root)).toEqual([]);
  Object.assign(frame, { w: 1280 });
});
it('shows the requested page above the day, from a link or a wind station', async () => {
  await phone.walk(['open:elfer', 'page:sound']);
  expect(pages()).toEqual(['sound', 'sky', 'why', 'models']);
  await phone.go('station:holfuy:1495');
  expect([S.site?.name, pages()[0]]).toEqual(['Hinterhorn Alm', 'live']);
  await phone.go('back');
  expect(pages()).toEqual(['sky', 'why', 'models']);
});
it('moves the focus into a pane that a shortcut opens, and leaves it in the list of launches', async () => {
  const press = async (key: string): Promise<void> => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    await phone.settle();
  };
  const place = (): string | undefined =>
    document.activeElement?.closest<HTMLElement>('.wide-list,.wide-layers,.wide-side')?.className;
  for (const [key, where] of [
    ['g', 'wide-side'],
    ['x', 'wide-side'],
    ['l', 'wide-layers'],
    ['b', 'wide-list']
  ] as const) {
    await phone.walk([]);
    (document.activeElement as HTMLElement | null)?.blur();
    await press(key);
    expect(place(), key).toBe(where);
  }
  /* the list itself, below the buttons above it */
  expect(document.activeElement!.closest('.wide-list > [data-scroll]')).not.toBeNull();
  await phone.walk([]);
  root.querySelector<HTMLElement>('.wide-list [data-act^="open:"]')!.focus();
  await phone.go(document.activeElement!.getAttribute('data-act')!);
  expect([S.pane, place()]).toEqual(['launch', 'wide-list']);
  /* one stop for each week */
  const stops = root.querySelectorAll('.wide-list .seven button:not([tabindex="-1"])');
  expect(stops).toHaveLength(root.querySelectorAll('.wide-list .seven').length);
});
it('names the place that is loading', async () => {
  await phone.walk(['here:196000,131000']);
  expect(root.querySelector('.wide-side h1')!.textContent).toBe('46.100°, 11.406°');
});
it('asks for the name of a new place and saves it', async () => {
  await phone.walk(['here:196000,129000', 'save']);
  const field = root.querySelector<HTMLInputElement>('input[data-type=name]')!;
  field.value = 'Wiese';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  act('named');
  await phone.settle();
  expect([S.site?.name, S.saved.map(({ name }) => name), S.naming]).toEqual(['Wiese', ['Wiese'], false]);
});
it.each(Object.entries(SCREENS))('has a name for every button and a meaning for every tap: %s', async (_name, acts) => {
  expect(await phone.walk(acts)).toEqual([]);
});
