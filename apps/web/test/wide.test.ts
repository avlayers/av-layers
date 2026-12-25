// @vitest-environment happy-dom
/** A big screen: every page of a launch has its place, and a pin gets its name there too. */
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

it.each([1280, 1920])('has every page of a launch once, %i px wide', async w => {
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
it('shows the page that is asked for above the day: by a link, or a tap on a wind station', async () => {
  await phone.walk(['open:elfer', 'page:sound']);
  expect(pages()).toEqual(['sound', 'sky', 'why', 'models']);
  await phone.go('station:holfuy:1495');
  expect([S.site?.name, pages()[0]]).toEqual(['Hinterhorn Alm', 'live']);
  await phone.go('back');
  expect(pages()).toEqual(['sky', 'why', 'models']);
});
it('says which place it is still looking for', async () => {
  await phone.walk(['here:196000,131000']);
  expect(root.querySelector('.wide-side h1')!.textContent).toBe('46.100°, 11.406°');
});
it('asks for the name of a new pin, and keeps it', async () => {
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
